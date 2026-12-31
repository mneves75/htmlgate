// Loads every page of an Instance and of the landing in Chrome, and fails when one's p95 is over the budget in budgets.json.
// Usage: pnpm run bench
import { loadavg } from "node:os";
import { importJWK, SignJWT } from "jose";
import { chromium, type Browser } from "playwright-core";
import budgets from "../budgets.json" with { type: "json" };
import { AUD, AUTHOR, settings, startCerts } from "../test/access.ts";
import { writeZip } from "../test/fixtures/zip.ts";
import { startSite, startWorkerd } from "../test/wrangler.ts";
import { send } from "./lib.ts";

const BUDGET_MS = process.env.CI ? budgets.bench.ciP95Ms : budgets.bench.p95Ms;
const WARMUP = 10; // Chrome takes about 40 ms more for the first seven or so sandboxed documents it opens.
const RUNS = 20;
const BUSY = 9; // At this 1-minute load a slow page says more about the machine than about the page.

type Pages = [name: string, path: string, status?: number][];
let over = 0, peakLoad = 0;

async function measure(browser: Browser, base: string, pages: Pages, headers: Record<string, string> = {}): Promise<void> {
  const page = await (await browser.newContext({ extraHTTPHeaders: headers })).newPage();
  for (const [name, path, status = 200] of pages) {
    const load = async () => {
      const res = await page.goto(base + path);
      if (res?.status() !== status) throw new Error(`${name} (${path}) answered ${res?.status()}, not ${status}.`);
      const ms = await page.evaluate<number>("performance.getEntriesByType('navigation')[0].loadEventEnd");
      if (!(ms > 0)) throw new Error(`${name} (${path}) has no load time: ${ms}.`);
      return ms;
    };
    for (let i = 0; i < WARMUP; i++) await load();
    let p50 = 0, p95 = Infinity;
    // The p95 of 20 loads is one load, so one pause of the machine decides it. A slow page is over twice.
    for (let attempt = 0; attempt < 2 && p95 >= BUDGET_MS; attempt++) {
      const ms: number[] = [];
      for (let i = 0; i < RUNS; i++) ms.push(await load());
      ms.sort((a, b) => a - b);
      [p50, p95] = [ms[RUNS / 2]!, ms[Math.ceil(RUNS * 0.95) - 1]!];
    }
    peakLoad = Math.max(peakLoad, loadavg()[0]!);
    if (p95 >= BUDGET_MS) over++;
    console.log(`${name.padEnd(36)} p50 ${p50.toFixed(1).padStart(6)}  p95 ${p95.toFixed(1).padStart(6)} ms${p95 >= BUDGET_MS ? "  OVER" : ""}`);
  }
}

const rows = Array.from({ length: 300 }, (_, i) => `<tr><td>${i}<td>item ${i}<td>${(i * 37) % 1000}<td>ok`).join("");
const report = (head: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Report</title>${head}</head><body><h1>Weekly report</h1><p>${"Lorem ipsum dolor sit amet. ".repeat(40)}</p><table>${rows}</table></body></html>`;
const CSS = "body{font:16px system-ui;margin:2rem}table{border-collapse:collapse;table-layout:fixed;width:30rem}td{padding:4px 8px;border:1px solid #ccc}";

async function instance(browser: Browser): Promise<void> {
  const certs = await startCerts();
  const { base, stop } = await startWorkerd(settings(certs.teamUrl));
  try {
    const jwt = await new SignJWT({ email: AUTHOR, type: "app" }).setProtectedHeader({ alg: "RS256", kid: "test-key" }).setIssuer(certs.teamUrl).setAudience(AUD)
      .setIssuedAt().setExpirationTime("1h").sign(await importJWK(certs.priv, "RS256"));
    const author = { "cf-access-jwt-assertion": jwt };
    const made = await send(`${base}/tokens/new`, { method: "POST", headers: { ...author, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: "name=bench" });
    const token = /<code id="new-token">(hg_[A-Za-z0-9]{40})<\/code>/.exec(await made.text())?.[1];
    const post = async (path: string, type: string, body: BodyInit) => {
      const res = await send(base + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type }, body }, 30_000);
      if (!res.ok) throw new Error(`POST ${path} answered ${res.status}.`);
      return res.json<{ slug: string }>();
    };
    const page = () => post("/api/shares", "application/json", JSON.stringify({ html: report(`<style>${CSS}</style>`), title: "Weekly report" }));
    const zip = writeZip([["index.html", report('<link rel="stylesheet" href="css/report.css">')], ["css/report.css", CSS]].map(([path, text]) => ({ path: path!, data: new TextEncoder().encode(text) })));
    const site = () => post("/api/shares?title=Weekly%20report", "application/zip", zip as Uint8Array<ArrayBuffer>);
    const open = async ({ slug }: { slug: string }) => (await post(`/api/shares/${slug}/visibility`, "application/json", '{"public":true}')).slug;
    const gated = (await page()).slug, publicPage = await open(await page()), gatedSite = (await site()).slug, publicSite = await open(await site());
    // With those four, one full page of a board.
    for (let i = 0; i < 46; i++) await page();
    await measure(browser, base, [
      ["home", "/"], ["tokens", "/tokens"], ["share settings", `/shares/${gated}/settings`], ["metrics", "/metrics"],
      ["viewer (gated, with its frame)", `/s/${gated}`], ["raw (gated)", `/s/${gated}/raw`],
      ["viewer (public, with its frame)", `/p/${publicPage}`], ["raw (public)", `/p/${publicPage}/raw`],
      ["site (public, index and stylesheet)", `/p/${publicSite}/1/`], ["site (gated, viewer and stylesheet)", `/s/${gatedSite}`],
      ["not found", "/s/AAAAAAAAAAAA", 404],
    ], author);
  } finally {
    await stop();
    await certs.close();
  }
}

async function landing(browser: Browser): Promise<void> {
  const { base, stop } = await startSite();
  try {
    await measure(browser, base, [["landing (pt-BR)", "/"], ["landing (en-US)", "/en/"]]);
  } finally {
    await stop();
  }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  await instance(browser);
  await landing(browser);
} finally {
  await browser.close();
}
const busy = over > 0 && peakLoad >= BUSY;
console.log(`\n${over || "No"} page(s) at or over ${BUDGET_MS} ms (p95 of ${RUNS} loads), peak load ${peakLoad.toFixed(1)}.${busy ? " The machine was busy, so that is no verdict: run it again on a quieter one." : ""}`);
process.exitCode = busy ? 2 : over ? 1 : 0;
