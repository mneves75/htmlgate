import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, test } from "vitest";
import { attenuateCapability, mintCapabilityRoot, sealCapabilityPop } from "../src/capability";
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

  test("blob_grants isolate restricted mounts, delegated expiry gates putBlob, 1000-hash check + CLI batching/429 retry + MIME diff work", async () => {
    const inst = await startInstance();
    const secretBytes = new TextEncoder().encode("<!doctype html><h1>Full Token Private CAS</h1>");
    const secretSha = await sha256HexBytes(secretBytes);
    expect((await inst.api("PUT", `/api/shares/blobs/${secretSha}`, secretBytes, { "content-type": "application/octet-stream" })).status).toBe(201);
    const fullShare = await inst.api("POST", "/api/shares", {
      kind: "site_cas",
      title: "Full CAS",
      files: [{ path: "index.html", sha256: secretSha, size: secretBytes.byteLength }],
    });
    expect(fullShare.status).toBe(201);

    // Restricted publisher token cannot mount full-token blob by guessing digest+size
    const pubTok = "hg_" + "G".repeat(40);
    const pubId = (await sha256Hex(pubTok)).slice(0, 12);
    await inst.store.createToken(pubId, AUTHOR, "pub-mount", await sha256Hex(pubTok), Date.now(), Date.now(), undefined, { role: "publisher" });
    const pubMountDenied = await inst.call("/api/shares", {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "site_cas",
        title: "Stolen Blob",
        files: [{ path: "index.html", sha256: secretSha, size: secretBytes.byteLength }],
      }),
    });
    expect(pubMountDenied.status).toBe(400);
    expect(((await pubMountDenied.json()) as { error: { code: string } }).error.code).toBe("blob_missing");

    // Commit-time fence casLiveBlobCheck also refuses ungranted blob even when pre-resolved by author
    const resolvedByAuthor = await inst.store.resolveCasBlobs(AUTHOR, [{ path: "index.html", sha256: secretSha, size: secretBytes.byteLength, contentType: "text/html; charset=utf-8" }]);
    expect(resolvedByAuthor.ok).toBe(true);
    if (!resolvedByAuthor.ok) throw new Error("unreachable");
    const directFence = await inst.store.createCasShare({
      slug: "Fence0000001",
      author: AUTHOR,
      title: "Bypass",
      description: null,
      tags: "{}",
      tokenId: pubId,
      now: Date.now(),
      limit: 100_000_000,
      expiry: { set: false, at: null },
      role: "publisher",
      cas: resolvedByAuthor,
    });
    expect(directFence).toBe("gone");

    // Once publisher proves possession by uploading exact bytes, grant allows checkBlobs + mount
    const pubUpload = await inst.call(`/api/shares/blobs/${secretSha}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/octet-stream" },
      body: secretBytes,
    });
    expect(pubUpload.status).toBe(200);
    const grantedCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({ hashes: [secretSha] }),
    });
    expect(((await grantedCheck.json()) as { missing: string[] }).missing).toEqual([]);
    const pubMountOk = await inst.call("/api/shares", {
      method: "POST",
      headers: { authorization: `Bearer ${pubTok}`, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "site_cas",
        title: "Proven Ownership",
        files: [{ path: "index.html", sha256: secretSha, size: secretBytes.byteLength }],
      }),
    });
    expect(pubMountOk.status).toBe(201);
    const pubSlug = ((await pubMountOk.json()) as { slug: string }).slug;

    // Update v2 with same bytes + verify diffVersions counts MIME change as modified
    const cssA = new TextEncoder().encode("/* v1 */");
    const cssSha = await sha256HexBytes(cssA);
    expect((await inst.api("PUT", `/api/shares/blobs/${cssSha}`, cssA, { "content-type": "application/octet-stream" })).status).toBe(201);
    const diffBase = await inst.api("POST", "/api/shares", {
      kind: "site_cas",
      title: "MIME Diff",
      files: [
        { path: "index.html", sha256: secretSha, size: secretBytes.byteLength },
        { path: "assets/style.css", sha256: cssSha, size: cssA.byteLength },
      ],
    });
    expect(diffBase.status).toBe(201);
    expect((await inst.api("PUT", `/api/shares/${diffBase.json.slug}`, {
      kind: "site_cas",
      files: [
        { path: "index.html", sha256: secretSha, size: secretBytes.byteLength },
        { path: "assets/style.css", sha256: cssSha, size: cssA.byteLength },
      ],
    })).status).toBe(200);
    inst.fake.sqlite.prepare("UPDATE version_blobs SET content_type = 'text/plain; charset=utf-8' WHERE slug = ? AND n = 2 AND path = 'assets/style.css'").run(diffBase.json.slug);
    const mimeDiff = await inst.api("GET", `/api/shares/${diffBase.json.slug}/diff?from=1&to=2`);
    expect(mimeDiff.status).toBe(200);
    expect(mimeDiff.json.modified.map((m: { path: string }) => m.path)).toEqual(["assets/style.css"]);
    expect(mimeDiff.json.unchangedCount).toBe(1);

    // Delegated capability expiry during streaming PUT /api/shares/blobs/:sha256 answers 401 and grants nothing
    const rootCap = await mintCapabilityRoot("dead0000cafe");
    await inst.store.createToken("dead0000cafe", AUTHOR, "cap-exp-blob", rootCap.digest, Date.now(), Date.now(), undefined, {
      role: "full",
      publicKey: rootCap.publicKey,
    });
    const expCap = await attenuateCapability(rootCap.token, { exp: Date.now() + 250, role: "slug_writer", slug: pubSlug });
    const streamBlob = new TextEncoder().encode("ephemeral stream blob");
    const streamSha = await sha256HexBytes(streamBlob);
    let sentFirst!: () => void;
    const firstChunkSent = new Promise<void>((r) => (sentFirst = r));
    const popAuth = await sealCapabilityPop(expCap, "PUT", `/api/shares/blobs/${streamSha}`);
    const reqStream = new ReadableStream<Uint8Array>({
      async start(c) {
        c.enqueue(streamBlob.slice(0, 5));
        sentFirst();
        await new Promise((r) => setTimeout(r, 320));
        c.enqueue(streamBlob.slice(5));
        c.close();
      },
    });
    const streamPutPromise = inst.call(`/api/shares/blobs/${streamSha}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${popAuth}`, "content-type": "application/octet-stream" },
      body: reqStream,
      duplex: "half",
    } as RequestInit);
    await firstChunkSent;
    expect((await streamPutPromise).status).toBe(401);
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", streamSha).n).toBe(0);

    // Full capability attenuated to --slug on a different Share cannot see or mount out-of-scope secretSha, create shares, or manage tokens
    const otherShare = await inst.api("POST", "/api/shares", { title: "Other Slug Scope", html: "<p>other</p>" });
    expect(otherShare.status).toBe(201);
    const otherSlug = otherShare.json.slug as string;
    const slugFullCap = await attenuateCapability(rootCap.token, { slug: otherSlug, bearer: true });
    const slugFullCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${slugFullCap}`, "content-type": "application/json" },
      body: JSON.stringify({ hashes: [secretSha] }),
    });
    expect(slugFullCheck.status).toBe(200);
    expect(((await slugFullCheck.json()) as { missing: string[] }).missing).toEqual([secretSha]);
    const slugFullMount = await inst.call(`/api/shares/${otherSlug}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${slugFullCap}`, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "site_cas",
        files: [{ path: "index.html", sha256: secretSha, size: secretBytes.byteLength }],
      }),
    });
    expect(slugFullMount.status).toBe(400);
    expect(((await slugFullMount.json()) as { error: { code: string } }).error.code).toBe("blob_missing");
    expect((await inst.call("/api/shares", {
      method: "POST",
      headers: { authorization: `Bearer ${slugFullCap}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Blocked", html: "<p>x</p>" }),
    })).status).toBe(403);
    expect((await inst.call("/api/tokens", {
      method: "GET",
      headers: { authorization: `Bearer ${slugFullCap}` },
    })).status).toBe(403);

    // Server /api/shares/blobs/check accepts 1000 distinct digests
    const thousand = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(64, "0"));
    const thousandCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json" },
      body: JSON.stringify({ hashes: thousand }),
    });
    expect(thousandCheck.status).toBe(200);
    expect(((await thousandCheck.json()) as { missing: string[] }).missing).toHaveLength(1000);
    const compactCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json", "x-htmlgate-compact-cas": "1" },
      body: JSON.stringify({ hashes: [thousand[0], secretSha, thousand[1], thousand[0]] }),
    });
    expect(compactCheck.status).toBe(200);
    expect(await compactCheck.json()).toEqual({ missing_indexes: [0, 2] });
    const packedHashes = Buffer.concat([thousand[0]!, secretSha, thousand[1]!, thousand[0]!].map((hash) => Buffer.from(hash, "hex"))).toString("base64");
    const packedCheck = await inst.call("/api/shares/blobs/check", {
      method: "POST",
      headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json", "x-htmlgate-compact-cas": "1" },
      body: JSON.stringify({ hashes_b64: packedHashes }),
    });
    expect(packedCheck.status).toBe(200);
    expect(await packedCheck.json()).toEqual({ missing_indexes: [0, 2] });
    for (const body of [
      { hashes_b64: "YQ==" },
      { hashes_b64: packedHashes, hashes: [secretSha] },
      { hashes_b64: Buffer.alloc(32 * 1001).toString("base64") },
    ]) {
      expect((await inst.call("/api/shares/blobs/check", {
        method: "POST",
        headers: { authorization: `Bearer ${inst.token}`, "content-type": "application/json", "x-htmlgate-compact-cas": "1" },
        body: JSON.stringify(body),
      })).status).toBe(400);
    }
    const compactPath = `/api/shares/${diffBase.json.slug}`;
    const compactHeaders = { authorization: `Bearer ${inst.token}`, "content-type": "application/gzip", "x-htmlgate-compact-cas": "1" };
    const compactManifest = JSON.stringify({ kind: "site_cas", files: [["index.html", secretSha, secretBytes.byteLength]] });
    const manifestLimit = 4 * 1024 * 1024;
    const compressedVersion = await inst.call(compactPath, {
      method: "PUT",
      headers: { ...compactHeaders, "if-match": `"${diffBase.json.slug}-v2"` },
      body: gzipSync(compactManifest.padEnd(manifestLimit)),
    });
    expect(compressedVersion.status).toBe(200);
    expect(await compressedVersion.json()).toMatchObject({ latest_version: 3 });
    const invalidGzip = await inst.call(compactPath, {
      method: "PUT",
      headers: compactHeaders,
      body: "plain text",
    });
    expect(invalidGzip.status).toBe(400);
    expect(await invalidGzip.json()).toMatchObject({ error: { code: "invalid_json" } });
    const inflatedOverflow = await inst.call(compactPath, {
      method: "PUT",
      headers: compactHeaders,
      body: gzipSync(compactManifest.padEnd(manifestLimit + 1)),
    });
    expect(inflatedOverflow.status).toBe(413);
    let cancelled = false;
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(manifestLimit + 1)); },
      cancel() { cancelled = true; },
    });
    const encodedOverflow = await inst.call(compactPath, {
      method: "PUT",
      headers: compactHeaders,
      body: oversizedBody,
      duplex: "half",
    } as RequestInit);
    expect(encodedOverflow.status).toBe(413);
    expect(cancelled).toBe(true);
    expect((await inst.api("GET", compactPath)).json.latest_version).toBe(3);

    // InstanceApi checks a full site in one request and retries 429 on blob PUT and manifest POST.
    const checkCalls: number[] = [];
    let packedChecks = 0;
    const commitFiles: unknown[] = [];
    let blobPutCalls = 0;
    let commitCalls = 0;
    let rejectLargeChecks = false;
    let malformedPackedReply = false;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const pathname = new URL(req.url!, "http://127.0.0.1").pathname;
        if (req.method === "POST" && pathname === "/api/shares/blobs/check") {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { hashes?: string[]; hashes_b64?: string };
          if (parsed.hashes_b64 !== undefined) {
            packedChecks++;
            if (malformedPackedReply) {
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ missing_indexes: [0, 0] }));
              return;
            }
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "invalid_arg", message: "hashes must be an array of 1 to 1000 SHA-256 digests." } }));
            return;
          }
          const hashes = parsed.hashes!;
          checkCalls.push(hashes.length);
          if (rejectLargeChecks && hashes.length > 250) {
            res.writeHead(413, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "body_too_large", message: "Too many hashes" } }));
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ missing: hashes.slice(0, 1) }));
          return;
        }
        if (req.method === "PUT" && pathname.startsWith("/api/shares/blobs/")) {
          blobPutCalls++;
          if (blobPutCalls === 1) {
            res.writeHead(429, { "retry-after": "0", "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "rate_limited", message: "slow down" } }));
            return;
          }
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({ sha256: pathname.split("/").pop(), size: 1, status: "created" }));
          return;
        }
        if (req.method === "POST" && pathname === "/api/shares") {
          commitCalls++;
          commitFiles.push(JSON.parse(Buffer.concat(chunks).toString("utf8")).files[0]);
          if (commitCalls === 1) {
            res.writeHead(429, { "retry-after": "0", "content-type": "application/json" });
            res.end(JSON.stringify({ error: { code: "rate_limited", message: "slow down" } }));
            return;
          }
          res.writeHead(201, { "content-type": "application/json" });
          res.end(JSON.stringify({
            slug: "Batch1234567",
            title: "Batched",
            description: null,
            url: `http://${req.headers.host}/s/Batch1234567`,
            public: false,
            visibility: "gated",
            latest_version: 1,
            metadata: {},
            created_at: 1000,
            updated_at: 1000,
            expires_at: null,
          }));
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const batchDir = mkdtempSync(join(tmpdir(), "htmlgate-cas-batch-"));
    try {
      const port = (server.address() as { port: number }).port;
      const { InstanceApi } = (await import(join(process.cwd(), "packages/cli/dist/api.js"))) as {
        InstanceApi: new (origin: string, token: string) => {
          publish(content: unknown, fields: { title: string }): Promise<{ slug: string }>;
        };
      };
      const api = new InstanceApi(`http://127.0.0.1:${port}`, rootCap.token);
      const casFiles = await Promise.all(
        Array.from({ length: 1000 }, async (_, idx) => {
          const data = new TextEncoder().encode(`file-${idx}`);
          const rel = `f-${idx}.txt`;
          const fullPath = join(batchDir, rel);
          writeFileSync(fullPath, data);
          return { path: rel, fullPath, shownPath: rel, sha256: await sha256HexBytes(data), size: data.byteLength };
        }),
      );
      const published = await api.publish({ kind: "site_cas", files: casFiles }, { title: "Batched" });
      expect(published.slug).toBe("Batch1234567");
      expect(packedChecks).toBe(1);
      expect(checkCalls).toEqual([1000]);
      expect(blobPutCalls).toBe(2); // 1 missing blob, 1 retried 429
      expect(commitCalls).toBe(2); // 1 retried 429 + 1 success
      expect(commitFiles[1]).toEqual({ path: casFiles[0]!.path, sha256: casFiles[0]!.sha256, size: casFiles[0]!.size });

      rejectLargeChecks = true;
      await api.publish({ kind: "site_cas", files: casFiles }, { title: "Legacy capped check" });
      expect(packedChecks).toBe(2);
      expect(checkCalls.slice(1)).toEqual([1000, 250, 250, 250, 250]);
      expect(blobPutCalls).toBe(6);
      expect(commitCalls).toBe(3);

      await api.publish({ kind: "site_cas", files: casFiles.slice(0, 4) }, { title: "Small site" });
      expect(packedChecks).toBe(2);
      expect(checkCalls.at(-1)).toBe(4);

      malformedPackedReply = true;
      await expect(api.publish({ kind: "site_cas", files: casFiles }, { title: "Malformed check" })).rejects.toMatchObject({ code: "bad_response" });
      expect(packedChecks).toBe(3);
      expect(checkCalls.at(-1)).toBe(4);
      expect(commitCalls).toBe(4);
    } finally {
      rmSync(batchDir, { recursive: true, force: true });
      await new Promise<void>((r) => server.close(() => r()));
    }

    // Cloning a page with a leading UTF-8 BOM preserves exact byte sequence and length
    const bomHtml = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("<!doctype html><h1>BOM</h1>")]);
    const bomCreated = await inst.call("/api/shares", {
      method: "POST",
      headers: {
        authorization: `Bearer ${inst.token}`,
        "content-type": "text/html; charset=utf-8",
        "x-htmlgate-meta": Buffer.from(JSON.stringify({ title: "BOM Page" }), "utf8").toString("base64url"),
      },
      body: bomHtml,
    });
    expect(bomCreated.status).toBe(201);
    const bomSlug = ((await bomCreated.json()) as { slug: string }).slug;
    const bomCloned = await inst.api("POST", `/api/shares/${bomSlug}/clone`, { title: "BOM Clone" });
    expect(bomCloned.status).toBe(201);
    const clonedRaw = new Uint8Array(await (await inst.call(`/s/${bomCloned.json.slug}/raw`, { as: AUTHOR })).arrayBuffer());
    expect(Array.from(clonedRaw.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(clonedRaw.byteLength).toBe(bomHtml.byteLength);
  }, 30_000);
});
