import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { InstanceApi } from "../../packages/cli/dist/api.js";

// Use the actual baseline CLI with the current connection helpers. No checkout or credentials are needed.
const ref = process.argv[2] ?? "3c5153f";
const baseSource = execFileSync("git", ["show", `${ref}:packages/cli/src/api.ts`], { encoding: "utf8" });
const baseJs = transformSync(baseSource, { loader: "ts", format: "esm", target: "es2022" }).code
  .replace(/"\.\/([^"\n]+\.js)"/g, (_, name) => JSON.stringify(pathToFileURL(resolve("packages/cli/dist", name)).href));
const { InstanceApi: BaselineApi } = await import(`data:text/javascript;base64,${Buffer.from(baseJs).toString("base64")}`);

const slug = "Abcd1234EFGH";
const fixtureDir = mkdtempSync(join(tmpdir(), "htmlgate-cas-wire-"));
mkdirSync(join(fixtureDir, "assets"), { recursive: true });
const files = Array.from({ length: 1000 }, (_, i) => {
  const path = i === 0 ? "index.html" : `assets/file-${String(i).padStart(4, "0")}.txt`;
  const data = Buffer.from(`Synthetic content ${i}`);
  const fullPath = join(fixtureDir, path);
  writeFileSync(fullPath, data);
  return { path, fullPath, shownPath: path, data, sha256: createHash("sha256").update(data).digest("hex"), size: data.length };
});
const rows = [];

try {
for (const [workload, fixture, missing] of [
  ["small unchanged", files.slice(0, 4), new Set()],
  ["unchanged", files, new Set()],
  ["one changed", files, new Set([files[492].sha256])],
  ["cold", files, new Set(files.map(({ sha256 }) => sha256))],
]) {
  for (const [cli, Api] of [[ref, BaselineApi], ["current", InstanceApi]]) {
    let counts;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      counts.requests++;
      counts.uploadBodyBytes += body.length;
      let response;
      if (req.url === "/api/shares/blobs/check") {
        counts.checks++;
        const check = JSON.parse(body);
        const packed = check.hashes_b64 === undefined ? null : Buffer.from(check.hashes_b64, "base64");
        const hashes = packed === null ? check.hashes : Array.from({ length: packed.length / 32 }, (_, i) => packed.toString("hex", i * 32, (i + 1) * 32));
        response = req.headers["x-htmlgate-compact-cas"] === "1"
          ? { missing_indexes: hashes.flatMap((hash, index) => missing.has(hash) ? [index] : []) }
          : { missing: hashes.filter((hash) => missing.has(hash)) };
      } else if (req.url.startsWith("/api/shares/blobs/")) {
        response = { sha256: req.url.split("/").pop(), size: body.length, status: "created" };
      } else {
        const manifest = JSON.parse(req.headers["content-type"] === "application/gzip" ? gunzipSync(body) : body);
        if (manifest.kind !== "site_cas" || manifest.files.length !== fixture.length) throw new Error("Unexpected CAS manifest");
        response = { slug, title: "Fixture", url: `http://${req.headers.host}/s/${slug}`, public: false, latest_version: 2, updated_at: 1000 };
      }
      const answer = JSON.stringify(response);
      counts.downloadBodyBytes += Buffer.byteLength(answer);
      if (workload !== "cold") await new Promise((done) => setTimeout(done, 12));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(answer);
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const api = new Api(`http://127.0.0.1:${server.address().port}`, "hg_synthetic");
      const elapsed = [];
      for (let i = 0; i < (workload === "cold" ? 1 : 12); i++) {
        counts = { requests: 0, checks: 0, uploadBodyBytes: 0, downloadBodyBytes: 0 };
        const started = performance.now();
        await api.replace(slug, { kind: "site_cas", files: fixture }, { title: "Fixture" });
        if (i > 0) elapsed.push(performance.now() - started);
      }
      elapsed.sort((a, b) => a - b);
      rows.push({ workload, cli, ...counts, ...(elapsed.length ? { medianMs: +elapsed[5].toFixed(1) } : {}) });
    } finally {
      await new Promise((done) => server.close(done));
    }
  }
}
} finally {
  rmSync(fixtureDir, { recursive: true, force: true });
}

console.table(rows);
