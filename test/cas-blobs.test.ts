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
import { AUTHOR as LIVE_AUTHOR } from "./instance";
import { asPerson, base, CLI } from "./helpers";

type Inst = Awaited<ReturnType<typeof startInstance>>;
const OCTET = { "content-type": "application/octet-stream" };
const text = (s: string) => new TextEncoder().encode(s);
/** A site_cas request body naming each file by its digest and size. */
const site = (title: string | undefined, ...files: [path: string, sha256: string, bytes: Uint8Array][]) =>
  ({ kind: "site_cas", title, files: files.map(([path, sha256, bytes]) => ({ path, sha256, size: bytes.byteLength })) });
/** A request under a chosen credential; anything but bytes and streams is sent as JSON. */
function as(inst: Inst, token: string) {
  return async (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) => {
    const raw = typeof body === "string" || body instanceof Uint8Array || body instanceof ReadableStream;
    const r = await inst.call(path, {
      method, duplex: "half",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
    } as RequestInit);
    return { status: r.status, json: (await r.json().catch(() => undefined)) as any };
  };
}
async function putBlob(inst: Inst, bytes: Uint8Array, status = 201): Promise<string> {
  const sha = await sha256HexBytes(bytes);
  expect((await inst.api("PUT", `/api/shares/blobs/${sha}`, bytes, OCTET)).status).toBe(status);
  return sha;
}
async function publisher(inst: Inst, letter: string): Promise<{ id: string; token: string }> {
  const token = "hg_" + letter.repeat(40);
  const id = (await sha256Hex(token)).slice(0, 12);
  await inst.store.createToken(id, AUTHOR, `pub-${letter}`, await sha256Hex(token), Date.now(), Date.now(), undefined, { role: "publisher" });
  return { id, token };
}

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
    const bytesA = text("<!doctype html><title>A</title><h1>A</h1>");
    const bytesB = text("/* css B */");
    const unused = text("/* in-flight lease */");

    const wrong = await inst.api("PUT", `/api/shares/blobs/${await sha256HexBytes(bytesA)}`, bytesB, OCTET);
    expect([wrong.status, wrong.json?.error?.code]).toEqual([400, "sha256_mismatch"]);
    const shaA = await putBlob(inst, bytesA);
    const shaB = await putBlob(inst, bytesB);
    await putBlob(inst, bytesA, 200);

    // A Share and its clone: two references to each blob.
    const s1 = await inst.api("POST", "/api/shares", site("CAS One", ["index.html", shaA, bytesA], ["app.css", shaB, bytesB]));
    expect(s1.status).toBe(201);
    await inst.api("POST", `/api/shares/${s1.json.slug}/visibility`, { public: true });
    const clone = await inst.api("POST", `/api/shares/${s1.json.slug}/clone`, { title: "CAS Clone" });
    expect([clone.status, clone.json.public]).toEqual([201, false]);

    // Anti-oracle: a publisher with no Share referencing a blob is told it is missing.
    const pub = as(inst, (await publisher(inst, "P")).token);
    expect(await pub("/api/shares/blobs/check", "POST", { hashes: [shaA, shaB] })).toEqual({ status: 200, json: { missing: [shaA, shaB] } });

    // An upload still in flight survives the erase of one Share and the expiry of the other.
    const shaUnused = await putBlob(inst, unused);
    const blobs = (sha: string) => inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", sha).n;
    expect(await inst.store.eraseShare(AUTHOR, s1.json.slug, Date.now() + 10)).toBe("erased");
    await inst.store.emptyTrash();
    expect(inst.fake.one<{ ref_count: number }>("SELECT ref_count FROM blobs WHERE sha256 = ?", shaA).ref_count).toBe(1);
    expect(blobs(shaUnused)).toBe(1);
    inst.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(clone.json.slug);
    expect(await inst.store.expire(Date.now())).toBe(1);
    await inst.store.emptyTrash();
    expect(blobs(shaA)).toBe(0);
    expect([...inst.fake.objects.keys()].some((k) => k.includes(shaA))).toBe(false);
    expect(blobs(shaUnused)).toBe(1);

    const huge = new Uint8Array(450_000);
    expect((await inst.api("PUT", `/api/shares/blobs/${await sha256HexBytes(huge)}`, huge, OCTET)).status).toBe(507);
  });

  test("blob_grants isolate restricted mounts, delegated expiry gates putBlob, 1000-hash check + CLI batching/429 retry + MIME diff work", async () => {
    const inst = await startInstance();
    const full = as(inst, inst.token);
    const secret = text("<!doctype html><h1>Full Token Private CAS</h1>");
    const secretSha = await putBlob(inst, secret);
    const stolen = site("Stolen Blob", ["index.html", secretSha, secret]);
    expect((await inst.api("POST", "/api/shares", site("Full CAS", ["index.html", secretSha, secret]))).status).toBe(201);

    // A restricted token cannot mount another's blob by guessing its digest and size.
    const { id: pubId, token: pubToken } = await publisher(inst, "G");
    const pub = as(inst, pubToken);
    const denied = await pub("/api/shares", "POST", stolen);
    expect([denied.status, denied.json?.error?.code]).toEqual([400, "blob_missing"]);
    // The commit-time check refuses it too, even when the blobs were resolved by the Author.
    const resolved = await inst.store.resolveCasBlobs(AUTHOR, [{ path: "index.html", sha256: secretSha, size: secret.byteLength, contentType: "text/html; charset=utf-8" }]);
    if (!resolved.ok) throw new Error("unresolved");
    expect(await inst.store.createCasShare({
      slug: "Fence0000001", author: AUTHOR, title: "Bypass", description: null, tags: "{}", tokenId: pubId,
      now: Date.now(), limit: 100_000_000, expiry: { set: false, at: null }, role: "publisher", cas: resolved,
    })).toBe("gone");

    // Uploading the exact bytes proves possession: then the check and the mount both see the blob.
    expect((await pub(`/api/shares/blobs/${secretSha}`, "PUT", secret, OCTET)).status).toBe(200);
    expect((await pub("/api/shares/blobs/check", "POST", { hashes: [secretSha] })).json.missing).toEqual([]);
    const mounted = await pub("/api/shares", "POST", stolen);
    expect(mounted.status).toBe(201);

    // A change of content type alone is a modification in a diff.
    const css = text("/* v1 */");
    const both = site("MIME Diff", ["index.html", secretSha, secret], ["assets/style.css", await putBlob(inst, css), css]);
    const diffBase = await inst.api("POST", "/api/shares", both);
    expect(diffBase.status).toBe(201);
    const compactPath = `/api/shares/${diffBase.json.slug}`;
    expect((await inst.api("PUT", compactPath, both)).status).toBe(200);
    inst.fake.sqlite.prepare("UPDATE version_blobs SET content_type = 'text/plain; charset=utf-8' WHERE slug = ? AND n = 2 AND path = 'assets/style.css'").run(diffBase.json.slug);
    const diff = await inst.api("GET", `${compactPath}/diff?from=1&to=2`);
    expect(diff.status).toBe(200);
    expect([diff.json.modified.map((m: { path: string }) => m.path), diff.json.unchangedCount]).toEqual([["assets/style.css"], 1]);

    // A delegated capability that expires while its upload streams in answers 401 and grants nothing.
    const root = await mintCapabilityRoot("dead0000cafe");
    await inst.store.createToken("dead0000cafe", AUTHOR, "cap-exp-blob", root.digest, Date.now(), Date.now(), undefined, { role: "full", publicKey: root.publicKey });
    const expiring = await attenuateCapability(root.token, { exp: Date.now() + 250, role: "slug_writer", slug: mounted.json.slug });
    const streamed = text("ephemeral stream blob");
    const streamSha = await sha256HexBytes(streamed);
    const slow = new ReadableStream<Uint8Array>({
      async start(c) {
        c.enqueue(streamed.slice(0, 5));
        await new Promise((r) => setTimeout(r, 320));
        c.enqueue(streamed.slice(5));
        c.close();
      },
    });
    const proof = await sealCapabilityPop(expiring, "PUT", `/api/shares/blobs/${streamSha}`);
    expect((await as(inst, proof)(`/api/shares/blobs/${streamSha}`, "PUT", slow, OCTET)).status).toBe(401);
    expect(inst.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM blobs WHERE sha256 = ?", streamSha).n).toBe(0);

    // A full capability narrowed to another Share sees and mounts nothing outside it, creates nothing, manages no token.
    const other = await inst.api("POST", "/api/shares", { title: "Other Slug Scope", html: "<p>other</p>" });
    expect(other.status).toBe(201);
    const narrowed = as(inst, await attenuateCapability(root.token, { slug: other.json.slug, bearer: true }));
    expect(await narrowed("/api/shares/blobs/check", "POST", { hashes: [secretSha] })).toEqual({ status: 200, json: { missing: [secretSha] } });
    const mount = await narrowed(`/api/shares/${other.json.slug}`, "PUT", site(undefined, ["index.html", secretSha, secret]));
    expect([mount.status, mount.json?.error?.code]).toEqual([400, "blob_missing"]);
    expect((await narrowed("/api/shares", "POST", { title: "Blocked", html: "<p>x</p>" })).status).toBe(403);
    expect((await narrowed("/api/tokens", "GET")).status).toBe(403);

    // The check takes 1,000 digests at once, and a compact form of the same question.
    const thousand = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(64, "0"));
    const many = await full("/api/shares/blobs/check", "POST", { hashes: thousand });
    expect([many.status, many.json.missing.length]).toEqual([200, 1000]);
    const compact = { "x-htmlgate-compact-cas": "1" };
    const asked = [thousand[0]!, secretSha, thousand[1]!, thousand[0]!];
    const packed = Buffer.concat(asked.map((hash) => Buffer.from(hash, "hex"))).toString("base64");
    for (const body of [{ hashes: asked }, { hashes_b64: packed }]) {
      expect(await full("/api/shares/blobs/check", "POST", body, compact)).toEqual({ status: 200, json: { missing_indexes: [0, 2] } });
    }
    for (const body of [{ hashes_b64: "YQ==" }, { hashes_b64: packed, hashes: [secretSha] }, { hashes_b64: Buffer.alloc(32 * 1001).toString("base64") }]) {
      expect((await full("/api/shares/blobs/check", "POST", body, compact)).status).toBe(400);
    }

    // A compressed manifest is bounded both before and after inflating.
    const gzip = { ...compact, "content-type": "application/gzip" };
    const manifest = JSON.stringify({ kind: "site_cas", files: [["index.html", secretSha, secret.byteLength]] });
    const limit = 4 * 1024 * 1024;
    const next = await full(compactPath, "PUT", gzipSync(manifest.padEnd(limit)), { ...gzip, "if-match": `"${diffBase.json.slug}-v2"` });
    expect([next.status, next.json.latest_version]).toEqual([200, 3]);
    const invalid = await full(compactPath, "PUT", "plain text", gzip);
    expect([invalid.status, invalid.json?.error?.code]).toEqual([400, "invalid_json"]);
    expect((await full(compactPath, "PUT", gzipSync(manifest.padEnd(limit + 1)), gzip)).status).toBe(413);
    let cancelled = false;
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(limit + 1)); },
      cancel() { cancelled = true; },
    });
    expect((await full(compactPath, "PUT", oversized, gzip)).status).toBe(413);
    expect(cancelled).toBe(true);
    expect((await inst.api("GET", compactPath)).json.latest_version).toBe(3);

    // The CLI checks a whole site in one request, falls back for an Instance that takes less, and retries a 429.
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
        const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(body));
        };
        const refuse = (status: number, code: string, headers?: Record<string, string>) => reply(status, { error: { code, message: code } }, headers);
        const sent = () => JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const pathname = new URL(req.url!, "http://127.0.0.1").pathname;
        if (req.method === "POST" && pathname === "/api/shares/blobs/check") {
          const parsed = sent() as { hashes?: string[]; hashes_b64?: string };
          if (parsed.hashes_b64 !== undefined) {
            packedChecks++;
            // As an Instance that knows only the older form answers.
            return malformedPackedReply ? reply(200, { missing_indexes: [0, 0] }) : reply(400, { error: { code: "invalid_arg", message: "hashes must be an array of 1 to 1000 SHA-256 digests." } });
          }
          const hashes = parsed.hashes!;
          checkCalls.push(hashes.length);
          return rejectLargeChecks && hashes.length > 250 ? refuse(413, "body_too_large") : reply(200, { missing: hashes.slice(0, 1) });
        }
        if (req.method === "PUT" && pathname.startsWith("/api/shares/blobs/")) {
          return ++blobPutCalls === 1 ? refuse(429, "rate_limited", { "retry-after": "0" }) : reply(201, { sha256: pathname.split("/").pop(), size: 1, status: "created" });
        }
        if (req.method === "POST" && pathname === "/api/shares") {
          commitFiles.push(sent().files[0]);
          if (++commitCalls === 1) return refuse(429, "rate_limited", { "retry-after": "0" });
          return reply(201, {
            slug: "Batch1234567", title: "Batched", description: null, url: `http://${req.headers.host}/s/Batch1234567`, public: false,
            visibility: "gated", latest_version: 1, metadata: {}, created_at: 1000, updated_at: 1000, expires_at: null,
          });
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const batchDir = mkdtempSync(join(tmpdir(), "htmlgate-cas-batch-"));
    tempDirs.push(batchDir);
    try {
      const { InstanceApi } = (await import(join(process.cwd(), "packages/cli/dist/api.js"))) as {
        InstanceApi: new (origin: string, token: string) => { publish(content: unknown, fields: { title: string }): Promise<{ slug: string }> };
      };
      const api = new InstanceApi(`http://127.0.0.1:${(server.address() as { port: number }).port}`, root.token);
      const casFiles = await Promise.all(Array.from({ length: 1000 }, async (_, idx) => {
        const data = text(`file-${idx}`);
        const rel = `f-${idx}.txt`;
        const fullPath = join(batchDir, rel);
        writeFileSync(fullPath, data);
        return { path: rel, fullPath, shownPath: rel, sha256: await sha256HexBytes(data), size: data.byteLength };
      }));
      const publish = (files: typeof casFiles, title: string) => api.publish({ kind: "site_cas", files }, { title });
      expect((await publish(casFiles, "Batched")).slug).toBe("Batch1234567");
      // One missing blob and one commit, each sent again after its 429.
      expect([packedChecks, checkCalls, blobPutCalls, commitCalls]).toEqual([1, [1000], 2, 2]);
      expect(commitFiles[1]).toEqual({ path: casFiles[0]!.path, sha256: casFiles[0]!.sha256, size: casFiles[0]!.size });

      rejectLargeChecks = true;
      await publish(casFiles, "Legacy capped check");
      expect([packedChecks, checkCalls.slice(1), blobPutCalls, commitCalls]).toEqual([2, [1000, 250, 250, 250, 250], 6, 3]);
      await publish(casFiles.slice(0, 4), "Small site");
      expect([packedChecks, checkCalls.at(-1)]).toEqual([2, 4]);
      malformedPackedReply = true;
      await expect(publish(casFiles, "Malformed check")).rejects.toMatchObject({ code: "bad_response" });
      expect([packedChecks, checkCalls.at(-1), commitCalls]).toEqual([3, 4, 4]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }

    // A clone keeps the exact bytes of a page that starts with a UTF-8 BOM.
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...text("<!doctype html><h1>BOM</h1>")]);
    const created = await full("/api/shares", "POST", bom, {
      "content-type": "text/html; charset=utf-8", "x-htmlgate-meta": Buffer.from(JSON.stringify({ title: "BOM Page" }), "utf8").toString("base64url"),
    });
    expect(created.status).toBe(201);
    const cloned = await inst.api("POST", `/api/shares/${created.json.slug}/clone`, { title: "BOM Clone" });
    expect(cloned.status).toBe(201);
    const raw = new Uint8Array(await (await inst.call(`/s/${cloned.json.slug}/raw`, { as: AUTHOR })).arrayBuffer());
    expect(Array.from(raw.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(raw.byteLength).toBe(bom.byteLength);
  }, 30_000);
});
