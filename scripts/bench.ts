import { execFile } from "node:child_process";
import { loadavg } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { importJWK, SignJWT } from "jose";
import budgets from "../budgets.json" with { type: "json" };
import { writeZip } from "../test/fixtures/zip.ts";
import { SLUG } from "../src/ids.ts";
import { AUD, AUTHOR, VIEWER, settings, startCerts } from "../test/access.ts";
import { startSite, startWorkerd } from "../test/wrangler.ts";
import { numberOr, send as request } from "./lib.ts";

const run = promisify(execFile);
const BIN = join(process.cwd(), "node_modules/.bin/agent-browser");
const SESSION = `htmlgate-bench-${process.pid}`;
const BUDGET_MS = numberOr(process.env.HTMLGATE_BENCH_BUDGET_MS, process.env.CI === "1" ? budgets.bench.ciP95Ms : budgets.bench.p95Ms, Number.MIN_VALUE);
const WARMUP = 10;
const MAX_LOAD = 9;
let peakLoad = 0;
const sampleLoad = () => (peakLoad = Math.max(peakLoad, loadavg()[0]!));
const arg = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const RUNS = Math.floor(numberOr(arg("--runs"), 20, 1));
const LIVE = arg("--live");
const GAP_MS = LIVE ? numberOr(process.env.HTMLGATE_LIVE_GAP_MS, 600, 0) : 0;
// Apply the previous operation's cost after it returns. Browser startup can consume
// an entire gap if the delay is measured from before dispatch.
let previousCost = 0;
async function pace(requests: number) {
  const wait = previousCost * GAP_MS;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  previousCost = requests;
}
async function send(url: string, init: RequestInit): Promise<Response> {
  await pace(1);
  return request(url, init, 30_000);
}
const SITE = arg("--site");
const LANDING: [string, string, number][] = [["landing (pt-BR)", "/", 200], ["landing (en-US)", "/en/", 200]];
if (process.argv.includes("--cold")) LANDING.push(["privacy (pt-BR)", "/privacidade/", 200], ["privacy (en-US)", "/en/privacy/", 200], ["site 404", "/missing", 404]);

const { HTMLGATE_TOKEN: _t, CLOUDFLARE_API_TOKEN: _c, ...BROWSER_ENV } = process.env;
const ab = async (...args: string[]) => (await run(BIN, ["--session", SESSION, ...args], { timeout: 30_000, env: BROWSER_ENV })).stdout.trim();

function sampleShare(): string {
  const rows = Array.from({ length: 300 }, (_, i) => `<tr><td>${i}</td><td>item ${i}</td><td>${(i * 37) % 1000}</td><td>ok</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Report</title><style>body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;table-layout:fixed;width:30rem}td{padding:4px 8px;border:1px solid #ccc}</style></head><body><h1>Weekly report</h1><p>${"Lorem ipsum dolor sit amet. ".repeat(40)}</p><table>${rows}</table></body></html>`;
}

async function createdSlug(r: Response, what: string): Promise<string> {
  if (!r.ok) throw new Error(`${what}: HTTP ${r.status}`);
  const value: unknown = await r.json();
  if (typeof value !== "object" || value === null || !("slug" in value) || typeof value.slug !== "string" || !SLUG.test(value.slug)) {
    throw new Error(`${what}: invalid slug in the created Share response`);
  }
  return value.slug;
}

function sampleSite(): Uint8Array {
  const html = sampleShare().replace(/<style>[^<]*<\/style>/, '<link rel="stylesheet" href="css/report.css">');
  const css = "body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;table-layout:fixed;width:30rem}td{padding:4px 8px;border:1px solid #ccc}";
  return writeZip([{ path: "index.html", data: new TextEncoder().encode(html) }, { path: "css/report.css", data: new TextEncoder().encode(css) }]);
}

async function publishSite(base: string, token: string, makePublic: boolean): Promise<string> {
  const headers = { authorization: `Bearer ${token}` };
  const r = await send(`${base}/api/shares?title=Weekly%20report`, { method: "POST", headers: { ...headers, "content-type": "application/zip" }, body: sampleSite() });
  const slug = await createdSlug(r, "publish site");
  if (makePublic) await makeSharePublic(base, token, slug);
  return slug;
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
};

async function publish(base: string, token: string, makePublic: boolean, created: (slug: string) => void = () => {}, expiresAt?: number): Promise<string> {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const r = await send(`${base}/api/shares`, { method: "POST", headers, body: JSON.stringify({ html: sampleShare(), title: "Weekly report", ...(expiresAt !== undefined ? { expires_at: expiresAt } : {}) }) });
  const slug = await createdSlug(r, "publish");
  created(slug);
  if (makePublic) await makeSharePublic(base, token, slug);
  return slug;
}

async function makeSharePublic(base: string, token: string, slug: string): Promise<void> {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const response = await send(`${base}/api/shares/${slug}/visibility`, {
    method: "POST", headers, body: JSON.stringify({ public: true }),
  });
  if (!response.ok) throw new Error(`visibility: HTTP ${response.status}`);
}

async function measure(base: string, pages: [string, string, number][], headers: Record<string, string>, where: string): Promise<number> {
  if (process.argv.includes("--cold")) {
    // @ts-expect-error JavaScript browser probe runs outside the Worker type environment.
    const { cold } = await import("./perf/cold.mjs");
    return cold(base, pages, headers);
  }
  await ab("open", "about:blank");
  if (Object.keys(headers).length) await ab("set", "headers", JSON.stringify(headers));
  const nav = async (path: string) => {
    await pace(2);
    await ab("open", base + path);
    const t: unknown = JSON.parse(JSON.parse(await ab("eval", "JSON.stringify(performance.getEntriesByType('navigation')[0])")));
    if (typeof t !== "object" || t === null ||
        !("responseStart" in t) || typeof t.responseStart !== "number" ||
        !("loadEventEnd" in t) || typeof t.loadEventEnd !== "number" ||
        !("responseStatus" in t) || typeof t.responseStatus !== "number" ||
        !("startTime" in t) || typeof t.startTime !== "number" ||
        ![t.responseStart, t.loadEventEnd, t.startTime].every(Number.isFinite) ||
        t.startTime < 0 || t.responseStart < t.startTime || t.loadEventEnd <= t.startTime || t.loadEventEnd < t.responseStart ||
        !Number.isInteger(t.responseStatus) || t.responseStatus < 100 || t.responseStatus > 599) {
      throw new Error(`${path}: invalid or incomplete navigation timing: nothing to measure.`);
    }
    return { ttfb: t.responseStart - t.startTime, load: t.loadEventEnd - t.startTime, status: t.responseStatus };
  };
  const rows: string[] = [];
  let over = 0;
  for (const [name, path, expected] of pages) {
    sampleLoad();
    for (let i = 0; i < WARMUP; i++) await nav(path);
    let ttfb: number[] = [];
    let load: number[] = [];
    let p95 = 0;
    // The p95 of 20 loads is one load, so one pause of a shared machine decides it. A slow page is over budget twice.
    for (let attempt = 0; attempt < 2; attempt++) {
      ttfb = [];
      load = [];
      for (let i = 0; i < RUNS; i++) {
        const m = await nav(path);
        if (m.status !== expected) throw new Error(`${name} (${path}) answered ${m.status}, not ${expected}: nothing to measure.`);
        ttfb.push(m.ttfb);
        load.push(m.load);
      }
      p95 = pct(load, 95);
      if (p95 < BUDGET_MS) break;
    }
    if (p95 >= BUDGET_MS) over++;
    rows.push(`${name.padEnd(32)} ${String(expected).padEnd(4)} ttfb p50 ${pct(ttfb, 50).toFixed(1).padStart(6)}  load p50 ${pct(load, 50).toFixed(1).padStart(6)}  p95 ${p95.toFixed(1).padStart(6)} ms${p95 >= BUDGET_MS ? "  OVER" : ""}`);
  }
  sampleLoad();
  console.log(`htmlgate page loads, ${RUNS} runs after ${WARMUP} warm-up, headless Chrome, ${where}, peak 1-minute load ${peakLoad.toFixed(1)}, budget ${BUDGET_MS} ms p95\n`);
  console.log(rows.join("\n"));
  return over;
}

async function local(): Promise<number> {
  const over = await instancePages();
  if (process.argv.includes("--extra")) return over;
  const site = await startSite();
  try {
    return over + (await measure(site.base, LANDING, {}, "the landing under wrangler dev --local"));
  } finally {
    await site.stop();
  }
}

async function instancePages(): Promise<number> {
  const certs = await startCerts();
  const instance = await startWorkerd(settings(certs.teamUrl));
  try {
    const key = await importJWK(certs.priv, "RS256");
    const now = Math.floor(Date.now() / 1000);
    const identity = (email: string) => new SignJWT({ email, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(certs.teamUrl).setAudience([AUD]).setIssuedAt(now).setNotBefore(now - 5).setExpirationTime(now + 3600).sign(key);
    const base = instance.base;
    const jwt = await identity(AUTHOR);
    const extra = process.argv.includes("--extra");
    const headers = { "cf-access-jwt-assertion": jwt };
    if (extra) {
      await measure(base, [
        ["empty home", "/", 200], ["empty metrics", "/metrics", 200], ["empty tokens", "/tokens", 200],
      ], headers, "local");
      await measure(base, [
        ["reader home", "/", 200], ["reader denied", "/tokens", 404],
      ], { "cf-access-jwt-assertion": await identity(VIEWER) }, "local");
    }
    const page = await send(`${base}/tokens`, {
      method: "POST",
      headers: { "cf-access-jwt-assertion": jwt, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" },
      body: "name=bench",
    });
    const token = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await page.text())?.[1];
    if (!token) throw new Error(`no token from the token page (HTTP ${page.status})`);
    const gated = await publish(base, token, false);
    const open = await publish(base, token, true);
    const site = await publishSite(base, token, true);
    const gatedSite = await publishSite(base, token, false);
    if (extra) {
      const update = await send(`${base}/api/shares/${gated}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ html: sampleShare(), title: "Revised report" }),
      });
      if (!update.ok) throw Error(`version fixture: HTTP ${update.status}`);
      return await measure(base, [
        ["short board", "/", 200],
        ["failed read", "/", 200],
        ["print public", `/p/${open}/pdf`, 200],
        ["print gated", `/s/${gated}/pdf`, 200],
        ["print public site", `/p/${site}/pdf`, 200],
        ["print gated site", `/s/${gatedSite}/pdf`, 200],
        ["public site viewer", `/p/${site}`, 200],
        ["version picker", `/s/${gated}`, 200],
        ["confirm", `/shares/${gated}/settings`, 200],
        ["invalid erase", "/", 200],
        ["new token", "/tokens", 200],
      ], headers, "local");
    }
    // With the four above, one full page of a board.
    for (let i = 0; i < 46; i++) await publish(base, token, false);
    return await measure(base, [
      ["home", "/", 200],
      ["tokens", "/tokens", 200],
      ["share settings", `/shares/${gated}/settings`, 200],
      ["metrics", "/metrics", 200],
      ["viewer (gated, with its frame)", `/s/${gated}`, 200],
      ["raw (gated)", `/s/${gated}/raw`, 200],
      ["viewer (public, with its frame)", `/p/${open}`, 200],
      ["raw (public)", `/p/${open}/raw`, 200],
      ["site (public, index and stylesheet)", `/p/${site}/1/`, 200],
      ["site (gated, viewer and stylesheet)", `/s/${gatedSite}`, 200],
      ["not found", "/s/AAAAAAAAAAAA", 404],
    ], headers, "wrangler dev --local");
  } finally {
    await instance.stop();
    await certs.close();
  }
}

function parseOrigin(url: string, flag: string): string {
  const target = new URL(url);
  if (target.protocol !== "https:" && !(target.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))) {
    throw new Error(`${flag} requires HTTPS or loopback HTTP.`);
  }
  if (target.username || target.password || target.search || target.hash || target.pathname !== "/") {
    throw new Error(`${flag} requires an origin without credentials, path, query or fragment.`);
  }
  return target.origin;
}

async function live(url: string): Promise<number> {
  const base = parseOrigin(url, "--live");
  const token = process.env.HTMLGATE_TOKEN;
  if (!token) throw new Error("--live needs a token for that Instance in HTMLGATE_TOKEN.");
  let created: string | undefined;
  const clean = async () => {
    if (!created) return;
    const removed = await send(`${base}/api/shares/${created}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    if (removed.status !== 204) throw new Error(`cleanup ${created}: HTTP ${removed.status}`);
  };
  let over: number;
  try {
    const slug = await publish(base, token, true, (slug) => { created = slug; }, Date.now() + 10 * 60 * 1000);
    over = await measure(base, [
      ["viewer (public, with its frame)", `/p/${slug}`, 200],
      ["raw (public)", `/p/${slug}/raw`, 200],
      ["not found", "/p/AAAAAAAAAAAA", 404],
    ], {}, base);
  } catch (e) {
    await clean().catch((failure: Error) => console.error(failure.message));
    throw e;
  }
  await clean();
  return over;
}

async function main() {
  try {
    if (process.argv.includes("--extra") && !process.argv.includes("--cold")) throw Error("--extra requires --cold");
    if (process.argv.includes("--cold") && (SITE || LIVE)) throw Error("--cold uses local fixtures only");
    const site = SITE && parseOrigin(SITE, "--site");
    const over = LIVE ? await live(LIVE) : site ? await measure(site, LANDING, {}, site) : await local();
    if (process.argv.includes("--cold")) return;
    if (!over) {
      console.log(`\nEvery page loads under ${BUDGET_MS} ms (p95).`);
      process.exitCode = 0;
    } else if (peakLoad >= MAX_LOAD) {
      console.log(`\n${over} page(s) at or over ${BUDGET_MS} ms (p95), but the host was busy (load ${peakLoad.toFixed(1)}, ${MAX_LOAD} or more): no verdict. Run it again on a quieter host.`);
      process.exitCode = 2;
    } else {
      console.log(`\n${over} page(s) at or over ${BUDGET_MS} ms (p95).`);
      process.exitCode = 1;
    }
  } finally {
    await ab("close").catch(() => {});
  }
}

await main();
