import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, test } from "vitest";
import { sha256Hex, sha256HexBytes } from "../src/ids";
import { readSite } from "../src/zip";
import { AUTHOR, startInstance, stopAccess } from "./reviewer-beta10-harness";
import { AUTHOR as LIVE_AUTHOR } from "./global-setup";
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

async function createTokenInWorkerd(name = "cas-live") {
  const res = await fetch(`${base}/tokens`, await asPerson(LIVE_AUTHOR, {
    method: "POST",
    headers: { origin: base, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    body: new URLSearchParams({ name }).toString(),
    redirect: "manual",
  }));
  const html = await res.text();
  const tok = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(html)?.[1];
  expect(tok, html).toBeTruthy();
  return tok!;
}

describe("author-scoped CAS blobs, delta sync, clone, diff, and lifecycle", () => {
  test("real workerd + CLI delta directory publish, diff, ZIP download, --zip opt-out, and zero-copy gated clone", async () => {
    const token = await createTokenInWorkerd();
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-cas-site-"));
    const home = mkdtempSync(join(tmpdir(), "htmlgate-cas-home-"));
    tempDirs.push(dir, home);

    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>v1</title><link rel=stylesheet href=assets/app.css><h1>V1</h1>");
    writeFileSync(join(dir, "assets/app.css"), "body { color: oklch(20% 0.02 240); }");
    writeFileSync(join(dir, "assets/logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><circle cx='5' cy='5' r='4'/></svg>");

    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".xdg"), HTMLGATE_URL: base, HTMLGATE_TOKEN: token, FORCE_AGENT_MODE: "1" };

    // 1. Default folder publish uses site_cas delta sync
    const p1 = await runCli(["publish", dir, "--title", "CAS Report", "--provenance", '{"commit":"abc123"}'], env);
    expect(p1.code, p1.stderr).toBe(0);
    const out1 = JSON.parse(p1.stdout) as { slug: string; kind: string };
    expect(out1.kind).toBe("site_cas");

    // Gated files serve cleanly via ticketed viewer flow
    const viewRes = await fetch(`${base}/s/${out1.slug}/raw`, await asPerson(LIVE_AUTHOR, { redirect: "manual" }));
    expect(viewRes.status).toBe(303);
    const ticketUrl = new URL(viewRes.headers.get("location")!, base).href;
    const cssRes = await fetch(new URL("assets/app.css", ticketUrl).href, { redirect: "manual" });
    expect(cssRes.status).toBe(200);
    expect(await cssRes.text()).toContain("oklch");

    // Version metadata includes provenance & file list; /zip reassembles readable site archive
    const v1Meta = (await (await fetch(`${base}/api/shares/${out1.slug}/versions/1`, { headers: { authorization: `Bearer ${token}` } })).json()) as {
      kind: string; provenance: { commit: string }; files: { path: string; size: number }[];
    };
    expect(v1Meta.kind).toBe("site_cas");
    expect(v1Meta.provenance).toEqual({ commit: "abc123" });
    expect(v1Meta.files.map((f) => f.path).sort()).toEqual(["assets/app.css", "assets/logo.svg", "index.html"]);

    const zipRes = await fetch(`${base}/api/shares/${out1.slug}/versions/1/zip`, { headers: { authorization: `Bearer ${token}` } });
    expect(zipRes.status).toBe(200);
    const zipEntries = await readSite(new Uint8Array(await zipRes.arrayBuffer()));
    expect(zipEntries.map((e) => e.path).sort()).toEqual(["assets/app.css", "assets/logo.svg", "index.html"]);

    // 2. Edit CSS and add notes.txt, keep logo.svg unchanged -> update v2 & inspect 1-query diff
    writeFileSync(join(dir, "assets/app.css"), "body { color: oklch(40% 0.08 180); }");
    writeFileSync(join(dir, "assets/notes.txt"), "release notes");
    const u2 = await runCli(["update", out1.slug, "--file", dir, "--title", "CAS Report v2"], env);
    expect(u2.code, u2.stderr).toBe(0);

    const diffRes = await runCli(["diff", out1.slug, "1", "2"], env);
    expect(diffRes.code, diffRes.stderr).toBe(0);
    const diff = JSON.parse(diffRes.stdout) as {
      from: number; to: number;
      added: { path: string }[]; removed: { path: string }[]; modified: { path: string }[]; unchangedCount: number;
    };
    expect(diff.from).toBe(1);
    expect(diff.to).toBe(2);
    expect(diff.added.map((e) => e.path)).toEqual(["assets/notes.txt"]);
    expect(diff.modified.map((e) => e.path)).toEqual(["assets/app.css"]);
    expect(diff.removed).toEqual([]);
    expect(diff.unchangedCount).toBe(2); // index.html + assets/logo.svg

    // 3. Make original Share Public, then clone via CLI -> cloned Share ALWAYS starts gated (public: false)
    expect((await runCli(["public", out1.slug], env)).code).toBe(0);
    const cl = await runCli(["clone", out1.slug, "--title", "Cloned Copy"], env);
    expect(cl.code, cl.stderr).toBe(0);
    const cloned = JSON.parse(cl.stdout) as { slug: string; visibility: string };
    expect(cloned.slug).not.toBe(out1.slug);
    expect(cloned.visibility).toBe("gated");
    expect((await fetch(`${base}/p/${cloned.slug}`, { redirect: "manual" })).status).toBe(404);

    // 4. --zip opt-out publishes legacy 'site' ZIP cleanly
    const optZip = await runCli(["publish", dir, "--zip", "--title", "Legacy Zip Opt-out"], env);
    expect(optZip.code, optZip.stderr).toBe(0);
    const zOut = JSON.parse(optZip.stdout) as { slug: string; kind: string };
    expect(zOut.kind).toBe("site");
  });

  test("CAS ref-counting, SHA-256 verification, anti-oracle scoping, quota enforcement, erase & expiry cleanup", async () => {
    const inst = await startInstance({ STORAGE_LIMIT_BYTES: "400000" });
    const bytesA = new TextEncoder().encode("<!doctype html><title>A</title><h1>A</h1>");
    const bytesB = new TextEncoder().encode("/* css B */");
    const bytesUnused = new TextEncoder().encode("/* in-flight lease */");
    const shaA = await sha256HexBytes(bytesA);
    const shaB = await sha256HexBytes(bytesB);
    const shaUnused = await sha256HexBytes(bytesUnused);

    // SHA-256 mismatch is refused with 400
    const badPut = await inst.api("PUT", `/api/shares/blobs/${shaA}`, bytesB, { "content-type": "application/octet-stream" });
    expect(badPut.status).toBe(400);
    expect(badPut.json.error.code).toBe("sha256_mismatch");

    // Valid blob puts succeed
    expect((await inst.api("PUT", `/api/shares/blobs/${shaA}`, bytesA, { "content-type": "application/octet-stream" })).status).toBe(201);
    expect((await inst.api("PUT", `/api/shares/blobs/${shaB}`, bytesB, { "content-type": "application/octet-stream" })).status).toBe(201);
    // Re-putting an already live blob is idempotent (200 exists)
    expect((await inst.api("PUT", `/api/shares/blobs/${shaA}`, bytesA, { "content-type": "application/octet-stream" })).status).toBe(200);

    // Create site_cas Share v1 + clone to v1 of Share 2 -> ref_count for A & B reaches 2
    const s1 = await inst.api("POST", "/api/shares", {
      kind: "site_cas",
      title: "CAS One",
      files: [
        { path: "index.html", sha256: shaA, size: bytesA.byteLength },
        { path: "app.css", sha256: shaB, size: bytesB.byteLength },
      ],
    });
    expect(s1.status).toBe(201);
    await inst.api("POST", `/api/shares/${s1.json.slug}/visibility`, { public: true });
    const clone = await inst.api("POST", `/api/shares/${s1.json.slug}/clone`, { title: "CAS Clone" });
    expect(clone.status).toBe(201);
    expect(clone.json.public).toBe(false);

    // Anti-oracle: publisher token with no Share referencing shaA MUST see shaA as missing!
    const pubTok = "hg_" + "P".repeat(40);
    const pubId = (await sha256Hex(pubTok)).slice(0, 12);
    await inst.store.createToken(pubId, AUTHOR, "pub-oracle", await sha256Hex(pubTok), Date.now(), Date.now(), undefined, { role: "publisher" });
    const oracleCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ hashes: [shaA, shaB] }),
    });
    expect(oracleCheck.status).toBe(200);
    expect(((await oracleCheck.json()) as { missing: string[] }).missing).toEqual([shaA, shaB]);

    // Upload an unrelated in-flight lease before erasing s1 & expiring clone
    expect((await inst.api("PUT", `/api/shares/blobs/${shaUnused}`, bytesUnused, { "content-type": "application/octet-stream" })).status).toBe(201);

    // Hard-erase s1: ref_count drops 2 -> 1, shared blobs remain intact in R2 & in-flight lease untouched!
    expect(await inst.store.eraseShare(AUTHOR, s1.json.slug, Date.now() + 10)).toBe("erased");
    await inst.store.emptyTrash();
    expect(inst.fake.one<{ ref_count: number }>("SELECT ref_count FROM blobs WHERE sha256 = ?", shaA).ref_count).toBe(1);
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", shaUnused).n).toBe(1);

    // Expire clone: ref_count drops 1 -> 0, queued in trash, emptyTrash deletes R2 objects without touching in-flight lease
    inst.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(clone.json.slug);
    expect(await inst.store.expire(Date.now())).toBe(1);
    await inst.store.emptyTrash();
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", shaA).n).toBe(0);
    expect([...inst.fake.objects.keys()].some((k) => k.includes(shaA))).toBe(false);
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", shaUnused).n).toBe(1);

    // Quota overflow refuses oversized blob
    const huge = new Uint8Array(450_000);
    const shaHuge = await sha256HexBytes(huge);
    expect((await inst.api("PUT", `/api/shares/blobs/${shaHuge}`, huge, { "content-type": "application/octet-stream" })).status).toBe(507);
  });
});
