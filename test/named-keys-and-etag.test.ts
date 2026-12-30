import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
import { attenuateCapability } from "../packages/cli/src/capability";
import { mintCapabilityRoot } from "../src/capability";
import { sha256Hex } from "../src/ids";
import { AUTHOR, PAGE, startInstance, stopAccess } from "./reviewer-beta10-harness";
import { AUTHOR as LIVE_AUTHOR } from "./instance";
import { asPerson, base, CLI } from "./helpers";

const runFile = promisify(execFile);
const tempDirs: string[] = [];

afterAll(async () => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
  await stopAccess();
});

async function runCli(args: string[], env: Record<string, string>) {
  try {
    const r = await runFile(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
    return { code: 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e: unknown) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

describe("named-key idempotent upserts and ETag / If-Match optimistic concurrency", () => {
  test("by-key/:key creates once, updates live Share, refuses concurrent duplicates, and rotates slug after delete or expiry", async () => {
    const inst = await startInstance();

    // 1. Concurrent first-create on an unmapped key produces only 1 live Share
    const [r1, r2] = await Promise.all([
      inst.api("PUT", "/api/shares/by-key/nightly-report", { html: PAGE, title: "Nightly A" }),
      inst.api("PUT", "/api/shares/by-key/nightly-report", { html: "<p>Nightly B</p>", title: "Nightly B" }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.json.slug).toBe(r2.json.slug);
    const liveSlug = r1.json.slug as string;
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE deleted_at IS NULL").n).toBe(1);

    // 2. ETag reflects slug + latest_version; weak / bare / stale If-Match returns 412 with current_slug + current_version and cleans up trash
    const curRes = await inst.call(`/api/shares/${liveSlug}`, { headers: { authorization: `Bearer ${inst.token}` } });
    const etag = curRes.headers.get("etag");
    expect(etag).toBe(`"${liveSlug}-v2"`);

    const objectsBefore = inst.fake.objects.size;
    const stalePut = await inst.api(
      "PUT",
      `/api/shares/${liveSlug}`,
      { html: "<p>stale collision</p>" },
      { "if-match": `"${liveSlug}-v1"` },
    );
    expect(stalePut.status).toBe(412);
    expect(stalePut.json.error.code).toBe("precondition_failed");
    expect(stalePut.json.error.current_slug).toBe(liveSlug);
    expect(stalePut.json.error.current_version).toBe(2);
    await inst.store.emptyTrash();
    expect(inst.fake.objects.size).toBe(objectsBefore);

    // Weak ETag and bare "v2" on by-key are refused with 412
    const weakPut = await inst.api("PUT", `/api/shares/by-key/nightly-report`, { html: "<p>weak</p>" }, { "if-match": `W/"${liveSlug}-v2"` });
    expect(weakPut.status).toBe(412);
    const bareKeyPut = await inst.api("PUT", `/api/shares/by-key/nightly-report`, { html: "<p>bare</p>" }, { "if-match": '"v2"' });
    expect(bareKeyPut.status).toBe(412);

    // Strong slug-bound ETag succeeds and advances version
    const goodPut = await inst.api(
      "PUT",
      `/api/shares/by-key/nightly-report`,
      { html: "<p>v3</p>" },
      { "if-match": `"${liveSlug}-v2"` },
    );
    expect(goodPut.status).toBe(200);
    expect(goodPut.json.latest_version).toBe(3);

    // 3. After soft delete, by-key allocates a FRESH 12-char slug; old generation's ETag cannot overwrite it
    expect((await inst.api("DELETE", `/api/shares/${liveSlug}`)).status).toBe(204);
    const afterDelete = await inst.api("PUT", "/api/shares/by-key/nightly-report", { html: "<p>reborn</p>", title: "Reborn" });
    expect(afterDelete.status).toBe(201);
    const rebornSlug = afterDelete.json.slug as string;
    expect(rebornSlug).not.toBe(liveSlug);
    const crossGenCollision = await inst.api(
      "PUT",
      "/api/shares/by-key/nightly-report",
      { html: "<p>overwrite reborn</p>" },
      { "if-match": `"${liveSlug}-v1"` },
    );
    expect(crossGenCollision.status).toBe(412);
    expect(crossGenCollision.json.error.current_slug).toBe(rebornSlug);
    expect(crossGenCollision.json.error.current_version).toBe(1);

    // 4. After expiry, by-key also allocates a fresh slug
    inst.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(rebornSlug);
    const afterExpire = await inst.api("PUT", "/api/shares/by-key/nightly-report", { html: "<p>post-exp</p>", title: "PostExp" });
    expect(afterExpire.status).toBe(201);
    expect(afterExpire.json.slug).not.toBe(rebornSlug);

    // 5. Scoped token cannot hijack another token's live publish key (403)
    const otherTok = "hg_" + "K".repeat(40);
    await inst.store.createToken((await sha256Hex(otherTok)).slice(0, 12), AUTHOR, "other-pub", await sha256Hex(otherTok), Date.now(), Date.now(), undefined, { role: "publisher" });
    const hijack = await inst.call("/api/shares/by-key/nightly-report", {
      method: "PUT",
      headers: { authorization: `Bearer ${otherTok}`, "content-type": "application/json" },
      body: JSON.stringify({ html: "<p>hijack</p>", title: "Hijack" }),
    });
    expect(hijack.status).toBe(403);

    // 6. If-Match on inactive key returns 412 without creating
    const ifMatchMissing = await inst.api("PUT", "/api/shares/by-key/never-created", { html: PAGE, title: "X" }, { "if-match": "*" });
    expect(ifMatchMissing.status).toBe(412);

    // 7. Slug-pinned full capability gets 403 (not 412 leaking current_slug) on another key and cannot create on unmapped key
    const rootCap = await mintCapabilityRoot("beef0000cafe");
    await inst.store.createToken("beef0000cafe", AUTHOR, "cap-slug-pin", rootCap.digest, Date.now(), Date.now(), undefined, {
      role: "full",
      publicKey: rootCap.publicKey,
    });
    const pinnedCap = await attenuateCapability(rootCap.token, { slug: "OtherSlug001", bearer: true });
    for (const badIfMatch of ["\"AbCdEfGhIjKl-v99\"", "\"bogus-v99\""]) {
      const crossKeyStale = await inst.call("/api/shares/by-key/nightly-report", {
        method: "PUT",
        headers: { authorization: `Bearer ${pinnedCap}`, "content-type": "application/json", "if-match": badIfMatch },
        body: JSON.stringify({ html: "<p>probe</p>", title: "Probe" }),
      });
      expect(crossKeyStale.status).toBe(403);
    }
    const unmappedCreate = await inst.call("/api/shares/by-key/fresh-key-blocked", {
      method: "PUT",
      headers: { authorization: `Bearer ${pinnedCap}`, "content-type": "application/json" },
      body: JSON.stringify({ html: "<p>create</p>", title: "Create" }),
    });
    expect(unmappedCreate.status).toBe(403);
  });

  test("CLI --key and --if-match work end-to-end against real workerd", async () => {
    const res = await fetch(`${base}/tokens`, await asPerson(LIVE_AUTHOR, {
      method: "POST",
      headers: { origin: base, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ name: "cli-key-tok" }).toString(),
      redirect: "manual",
    }));
    const token = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await res.text())?.[1];
    expect(token).toBeTruthy();

    const dir = mkdtempSync(join(tmpdir(), "htmlgate-key-cli-"));
    tempDirs.push(dir);
    const htmlFile = join(dir, "report.html");
    writeFileSync(htmlFile, "<h1>V1</h1>");
    const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, ".xdg"), HTMLGATE_URL: base, HTMLGATE_TOKEN: token!, FORCE_AGENT_MODE: "1" };

    const c1 = await runCli(["publish", htmlFile, "--key", "daily.build", "--title", "Daily"], env);
    expect(c1.code, c1.stderr).toBe(0);
    const out1 = JSON.parse(c1.stdout) as { slug: string; created: boolean; latest_version: number; etag: string };
    expect(out1.created).toBe(true);
    expect(out1.latest_version).toBe(1);
    expect(out1.etag).toBe(`"${out1.slug}-v1"`);

    writeFileSync(htmlFile, "<h1>V2</h1>");
    const c2 = await runCli(["publish", htmlFile, "--key", "daily.build", "--if-match", out1.etag], env);
    expect(c2.code, c2.stderr).toBe(0);
    const out2 = JSON.parse(c2.stdout) as { slug: string; created: boolean; latest_version: number };
    expect(out2.slug).toBe(out1.slug);
    expect(out2.created).toBe(false);
    expect(out2.latest_version).toBe(2);

    const stale = await runCli(["update", out1.slug, "--file", htmlFile, "--if-match", "1"], env);
    expect(stale.code, stale.stderr).toBe(9);
    expect(JSON.parse(stale.stderr).error.code).toBe("precondition_failed");

    const noTarget = await runCli(["publish", htmlFile, "--if-match", out1.etag], env);
    expect(noTarget.code).not.toBe(0);
    expect(JSON.parse(noTarget.stderr).error.code).toBe("invalid_arg");
  });
});
