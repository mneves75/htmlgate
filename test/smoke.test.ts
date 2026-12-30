// scripts/smoke.mjs against a stand-in Instance: a fetch of its own, preloaded into the script's process. No Worker starts.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "htmlgate-smoke-"));
const preload = join(dir, "instance.mjs");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

writeFileSync(preload, String.raw`
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
https.get = (url, init, done) => {
  fetch(url, init).then(async (res) => done(Object.assign(Readable.from([await res.text()]), { statusCode: res.status, headers: Object.fromEntries(res.headers) })));
  return { on() { return this; } };
};
syncBuiltinESMExports();
const scenario = process.env.SCENARIO;
const note = (seen) => console.log("SEEN " + JSON.stringify({ ...seen, at: Date.now() }));
let clock = Date.now();
if (process.env.PACED) {
  // A minute of pauses passes at once.
  Date.now = () => clock;
  globalThis.setTimeout = (callback, ms) => {
    clock += ms;
    queueMicrotask(callback);
  };
}
if (scenario.startsWith("hang-")) {
  // The deadline still fires, after a thirtieth of the time smoke asks for.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => {
    note({ deadline: ms });
    return timeout(Math.ceil(ms / 30));
  };
}
const shares = new Map();
const json = (body, status = 200) => Response.json(body, { status });
const missing = () => new Response("missing", { status: 404, headers: { "referrer-policy": "no-referrer" } });
const publish = (target, share, expires_at) => {
  const slug = scenario === "slug" ? "../not-owned" : "ABCDEFGHIJK" + (shares.size + 1);
  shares.set(slug, { ...share, public: false });
  return json({ slug, public: false, url: target.origin + "/s/" + slug, expires_at }, 201);
};
let stalled = false;
const stall = (init, fail) => {
  stalled = true;
  const timer = setTimeout(() => fail(new Error("the Instance never answered")), 60_000);
  init.signal?.addEventListener("abort", () => { clearTimeout(timer); fail(init.signal.reason); }, { once: true });
};
const GATES = {
  "gate-path": "https://evil.example/team.cloudflareaccess.com/login",
  "gate-query": "https://evil.example/?next=https://team.cloudflareaccess.com/login",
  "gate-suffix": "https://team.cloudflareaccess.com.evil.example/login",
  "gate-http": "http://team.cloudflareaccess.com/login",
  "gate-credentials": "https://user:password@team.cloudflareaccess.com/login",
  "gate-port": "https://team.cloudflareaccess.com:8443/login",
  "gate-nested": "https://nested.team.cloudflareaccess.com/login",
  "gate-malformed": "not a URL",
};
// An Instance with a content host: bodies are framed by a page on another origin, which their policy has to name.
const content = ["content", "unnamed"].includes(scenario) ? "https://content.example" : "";
const RAW = {
  "content-security-policy": "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'" + (scenario === "content" ? " https://instance.example" : ""), "referrer-policy": "no-referrer",
  "cache-control": "private, no-cache, no-transform", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
};
globalThis.fetch = async (url, init = {}) => {
  const target = new URL(url), path = target.pathname, method = init.method ?? "GET", authenticated = Boolean(init.headers?.authorization);
  note({ path, method, authenticated, redirect: init.redirect ?? "follow", scheme: target.protocol });
  if (!stalled && path === "/" && scenario === "hang-fetch") return new Promise((_, reject) => stall(init, reject));
  if (!stalled && path === "/api/shares" && !authenticated && scenario === "hang-body") {
    return new Response(new ReadableStream({ start: (controller) => stall(init, (e) => controller.error(e)) }), { status: 401 });
  }
  if (target.protocol === "http:" && scenario !== "cleartext") {
    if (path.startsWith("/api/")) return json({ error: { code: "https_required" } }, 403);
    return new Response(null, { status: 301, headers: { location: "https://" + target.host + path } });
  }
  if (authenticated && scenario === "redirect") {
    if (init.redirect !== "manual") note({ path: "/redirect-target", method, authenticated });
    return new Response(null, { status: 302, headers: { location: "https://other.example/redirect-target" } });
  }
  if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /p/\nDisallow: /\n");
  if (path === "/api/onboard") return json({ expiry: { default_days: 30 } });
  if (path === "/" || path === "/tokens" || path.startsWith("/s/")) {
    return new Response(null, { status: 302, headers: { location: GATES[scenario] ?? "https://team.cloudflareaccess.com/login" } });
  }
  if (path === "/api/shares") {
    if (!authenticated) return json({ error: { code: "unauthorized" } }, 401);
    if (init.headers["content-type"] === "application/zip") return publish(target, { zip: new Uint8Array(init.body) }, Number(target.searchParams.get("expires_at")));
    const { html, expires_at = Date.now() + 30 * 86_400_000 } = JSON.parse(init.body);
    return html.length > 2 * 1024 * 1024 ? json({ error: { code: "html_too_large" } }, 413) : publish(target, { html }, expires_at);
  }
  const [, area, first, rest = ""] = /^\/(p|api\/shares)\/([^/]+)\/?(.*)$/.exec(path) ?? [];
  const share = shares.get(first);
  if (area === "api/shares") {
    if (method === "DELETE") return new Response(null, { status: scenario === "delete" ? 503 : 204 });
    if (method === "PATCH") return json({ expires_at: JSON.parse(init.body).expires_at });
    if (rest === "versions/1/zip") return new Response(share.zip);
    if (rest === "versions/1") return json({ html: share.html, size: share.html.length });
    if (scenario === "visibility") return json({}, 503);
    share.public = JSON.parse(init.body).public;
    return json({});
  }
  if (area !== "p" || !share?.public) return missing();
  if (rest === "card.jpg") return new Response(new Uint8Array(2048), { headers: { "content-type": "image/jpeg" } });
  if (rest === "raw") {
    if (share.zip) return new Response(null, { status: 303, headers: { location: content + "/p/" + first + "/1/" } });
    const framed = init.headers?.["sec-fetch-dest"] === "iframe";
    const added = scenario === "changed" && framed ? "<script src=https://analytics.example></script>" : "";
    return new Response(share.html + added, { headers: RAW, status: scenario === "frame" && framed ? 503 : 200 });
  }
  if (rest === "1/css/s.css") return new Response("p{color:rgb(1,2,3)}", { headers: RAW });
  if (rest === "1/") return scenario === "no-index" ? missing() : new Response('<!doctype html><title>smoke site</title><link rel="stylesheet" href="css/s.css"><p>site</p>', { headers: RAW });
  return new Response('<iframe class="share" src="' + content + '/p/' + first + '/raw?v=1&amp;o=0"></iframe>');
};
`);

interface Seen { path?: string; method: string; authenticated: boolean; redirect: string; scheme: string; at: number; deadline?: number }
const OWN = [1, 2, 3, 4].map((n) => `/api/shares/ABCDEFGHIJK${n}`);

/** Runs smoke in a scenario. It pauses between requests, for a zone's rate rule; these runs do not wait for that unless `paced`. */
async function smoke(scenario = "pass", paced = false) {
  const child = spawn(process.execPath, ["--import", preload, "scripts/smoke.mjs", "https://instance.example"], {
    timeout: 10_000,
    env: { ...process.env, HTMLGATE_TOKEN: "hg_disposable-control", SCENARIO: scenario, ...(paced ? { PACED: "1" } : { HTMLGATE_LIVE_GAP_MS: "0" }) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => { out += chunk; });
  child.stderr.on("data", (chunk: Buffer) => { out += chunk; });
  const code = await new Promise<number | null>((resolve, reject) => child.once("error", reject).once("close", resolve));
  expect(out).not.toContain("hg_disposable-control");
  const seen = out.split("\n").filter((line) => line.startsWith("SEEN ")).map((line) => JSON.parse(line.slice(5)) as Seen);
  return { code, out, seen, deleted: seen.filter((r) => r.method === "DELETE").map((r) => r.path) };
}

test.concurrent.each(["pass", "content"])("smoke passes on a sound Instance (%s), deletes what it made, and sends its token over https only", async (scenario) => {
  const { code, out, seen, deleted } = await smoke(scenario);
  expect(code, out).toBe(0);
  expect(out).toContain("PASS  plain http serves nothing");
  expect(deleted).toEqual(OWN);
  expect(seen.filter((r) => r.scheme === "http:").map((r) => r.path)).toEqual(["/p/AAAAAAAAAAAA", "/api/shares"]);
  expect(seen.filter((r) => r.authenticated).every((r) => r.scheme === "https:")).toBe(true);
});

test.concurrent.each([
  ...["gate-path", "gate-query", "gate-suffix", "gate-http", "gate-credentials", "gate-port", "gate-nested", "gate-malformed"].map((s) => [s, /^FAIL {2}a signed-out request to a gated route/m] as const),
  ["hang-fetch", /^FAIL .*(?:timeout|aborted)/im], ["hang-body", /^FAIL .*(?:timeout|aborted)/im],
  ["cleartext", /^FAIL {2}plain http serves nothing.*\/p\/AAAAAAAAAAAA over http answered 404/m],
  ["changed", /^FAIL {2}making a Share public.*a Cloudflare feature changes it on the way$/m],
  ["frame", /^FAIL {2}making a Share public.*answered a browser 503$/m],
  ["unnamed", /^FAIL {2}making a Share public.*the viewer may not frame it: its policy is sandbox .*'self'$/m],
  ["no-index", /^FAIL {2}a site publishes from a zip.*answered a browser 404$/m],
  ["visibility", /visibility on failed/], ["delete", /^FAIL {2}cleanup.*503/m],
] as const)("smoke fails on an Instance with %s, and still deletes what it made", async (scenario, finding) => {
  const { code, out, seen, deleted } = await smoke(scenario);
  expect(code, out).toBe(1);
  expect(out).toMatch(finding);
  expect(out).not.toMatch(/All \d+ live checks passed/);
  expect(deleted).toEqual(OWN);
  if (scenario.startsWith("hang-")) expect(new Set(seen.flatMap((r) => r.deadline ?? []))).toEqual(new Set([10_000]));
});

test.concurrent("smoke never follows a redirect with its token, and never deletes a slug it cannot read", async () => {
  const redirected = await smoke("redirect");
  expect(redirected.code).toBe(1);
  const authenticated = redirected.seen.filter((r) => r.authenticated);
  expect(authenticated.length).toBeGreaterThan(0);
  expect(authenticated.every((r) => r.redirect === "manual" && r.path !== "/redirect-target")).toBe(true);
  const { code, out, deleted } = await smoke("slug");
  expect([code, deleted]).toEqual([1, []]);
  expect(out).toMatch(/invalid slug/);
});

// A rate rule may allow as few as 20 requests in 10 s from one address on /p/, /f/ and /api/ (docs/operator.md).
test.concurrent("smoke keeps its requests at least 600 ms apart", async () => {
  const { code, out, seen } = await smoke("pass", true);
  expect(code, out).toBe(0);
  const times = seen.filter((r) => r.path).map((r) => r.at);
  expect(times.length).toBeGreaterThan(10);
  expect(Math.min(...times.slice(1).map((t, i) => t - times[i]!))).toBeGreaterThanOrEqual(600);
});
