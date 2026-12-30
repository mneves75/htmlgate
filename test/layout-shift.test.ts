// The layout-shift recorder. Every page loads on a slow connection with the cache off, at four widths, and then
// runs its main flows. Two instruments: the browser's layout-shift entries (with recent input or not), and the
// place of every control, heading and row before and after each step, which also sees a move under 3 px and a
// node that was replaced. A step names what the person asked to move; anything else that moves is a finding.
// HTMLGATE_SHIFT_OUT=<dir> writes report.json there; HTMLGATE_UI_SHOTS=<dir> adds light and dark screenshots.
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { afterAll, beforeAll, expect, inject, test } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { writeZip } from "./fixtures/zip";
import siteWorker from "../site/src/worker";
import { accessJwt, api, base, mintToken } from "./helpers";
import { close, listen, settings, startInstance, AUTHOR, type Instance } from "./instance";
import { launchTestBrowser } from "./pw";

const WIDTHS = [[320, 640], [375, 812], [768, 1024], [1280, 800]] as const;
const SLOW = { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750 };
const OUT = process.env.HTMLGATE_SHIFT_OUT;
const SHOTS = process.env.HTMLGATE_UI_SHOTS;

type Box = [x: number, y: number, top: number, w: number, h: number, flags: number];
interface Shift { step: string; value: number; input: boolean; expected: boolean; nodes: string[] }
interface Rec { page: string; width: number; ms: number; shifts: Shift[]; moves: string[] }
interface StepOpts { after?: string; within?: string; query?: boolean; quiet?: number }
declare const __ls: { begin: (step: string, after?: string, within?: string, quiet?: number) => Record<string, Box>; end: () => Promise<Record<string, Box>>; take: (wait: boolean) => Promise<Shift[]>; wide: () => string | null };

/** Runs in the page before any of its scripts. Plain JavaScript in a string: the tests are typed for a Worker, not a DOM. */
const PROBE = String.raw`(() => {
  const KEYS = "a[href],button,input,select,textarea,summary,time,h1,h2,h3,th,p,pre,iframe,video,table,section,footer,.state,.flap,.panel,.notice,.pass,[role=status],[role=alert]";
  const NAMED = {
    toolbar: ".hg-toolbar", status: ".hg-board-status", pager: ".hg-pager", board: ".board",
    head: "thead", row: "tr.hg-data-row",
  };
  const ROWS = "tbody";
  const shifts = [];
  let step = "load", anchor = null, within = "", pending = 0, quiet = 60, quietSince = performance.now();
  // What the person asked to move: everything after the anchor in document order, or everything inside "within".
  const asked = (n) => Boolean((anchor && anchor.compareDocumentPosition(n) & 4) || (within && n.closest(within)));
  const path = (n) => {
    const parts = [];
    for (let e = n; e && e !== document.body && parts.length < 3; e = e.parentElement) {
      parts.unshift(e.localName + (e.id ? "#" + e.id : "") + [...e.classList].slice(0, 2).map((c) => "." + c).join(""));
    }
    return parts.join(">");
  };
  const at = (r) => Math.round(r.x) + "," + Math.round(r.y);
  const record = (entries) => {
    for (const e of entries) {
      const moved = e.sources.map((s) => ({ el: s.node instanceof Element ? s.node : s.node ? s.node.parentElement : null, s }));
      shifts.push({
        step, value: e.value, input: e.hadRecentInput, expected: moved.length > 0 && moved.every((m) => m.el && asked(m.el)),
        nodes: moved.map((m) => path(m.el) + " " + at(m.s.previousRect) + " -> " + at(m.s.currentRect)),
      });
    }
  };
  const observer = new PerformanceObserver((list) => record(list.getEntries()));
  observer.observe({ type: "layout-shift", buffered: true });
  const fetch0 = window.fetch;
  // A request is out until its last byte: on this link the rows arrive well after the headers.
  window.fetch = async (...args) => {
    pending++;
    try {
      const response = await fetch0(...args);
      await response.clone().arrayBuffer();
      return response;
    } finally {
      pending--;
      quietSince = performance.now();
    }
  };
  for (const type of ["input", "click", "keydown"]) addEventListener(type, () => { quietSince = performance.now(); }, true);
  // Settled: loaded, no request out, none started for "quiet" ms, no animation running, and two frames painted.
  // The wait runs here, not as a poll from the test, so a slow host costs one round trip a step.
  const busy = () => document.readyState !== "complete" || pending > 0 || performance.now() - quietSince < quiet || document.getAnimations().some((a) => a.playState === "running");
  const settled = () => new Promise((done) => {
    const tick = () => { if (busy()) setTimeout(tick, 16); else requestAnimationFrame(() => requestAnimationFrame(() => done())); };
    tick();
  });
  const snap = () => {
    const out = {}, seen = new Map();
    const add = (el, name, sized) => {
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      const n = (seen.get(name) || 0) + 1;
      seen.set(name, n);
      const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      out[name + "#" + n] = [r.x, r.y + scrollY, r.y, r.width, r.height, (inView ? 1 : 0) | (el.closest(ROWS) ? 2 : 0) | (sized ? 4 : 0) | (asked(el) ? 8 : 0)];
    };
    for (const [name, sel] of Object.entries(NAMED)) for (const el of document.querySelectorAll(sel)) add(el, name, true);
    for (const el of document.querySelectorAll(KEYS)) {
      const id = el.id || el.getAttribute("name") || el.getAttribute("href") || el.getAttribute("datetime") || el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 32);
      add(el, el.localName + "." + (el.classList[0] || "") + "|" + id, el.matches("a,button,input,select,textarea,summary"));
    }
    return out;
  };
  window.__ls = {
    begin(name, after, inside, wait) {
      record(observer.takeRecords());
      step = name;
      quiet = wait || 60;
      anchor = after ? document.querySelector(after) : null;
      within = inside || "";
      quietSince = performance.now();
      return snap();
    },
    async end() {
      await settled();
      record(observer.takeRecords());
      const out = snap();
      step = "idle"; anchor = null; within = "";
      return out;
    },
    async take(wait) {
      if (wait) await settled();
      record(observer.takeRecords());
      return shifts.splice(0);
    },
    wide() {
      const over = document.documentElement.scrollWidth - innerWidth;
      if (over <= 0) return null;
      let worst = null, edge = innerWidth + 0.5;
      for (const el of document.body.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.right > edge) { edge = r.right; worst = el; }
      }
      return "the page is " + over + " px wider than the viewport, at " + path(worst);
    },
  };
})()`;

const until = async (page: Page, expr: string, timeoutMs = 20_000) => {
  for (const deadline = Date.now() + timeoutMs; ;) {
    try {
      if (await page.evaluate(expr)) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${expr} at ${page.url()}`);
    await page.waitForTimeout(20);
  }
};
const FRAMES = "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))";

function moved(step: string, a: Record<string, Box>, b: Record<string, Box>, query = false): string[] {
  const out: string[] = [];
  const far = (x: number, y: number) => Math.abs(x - y) > 0.5;
  for (const [key, p] of Object.entries(a)) {
    const q = b[key];
    const flags = q ? p[5] | q[5] : 0;
    if (!q || !(flags & 1) || flags & 8 || (query && flags & 2)) continue;
    // Page coordinates for the flow, viewport coordinates for what is sticky or fixed: one of them holds still.
    const place = far(p[0], q[0]) || (far(p[1], q[1]) && far(p[2], q[2]));
    const size = Boolean(flags & 4) && (far(p[3], q[3]) || far(p[4], q[4]));
    if (place || size) out.push(`${step}: ${key} ${p.slice(0, 2).map(Math.round)} ${p.slice(3, 5).map(Math.round)} -> ${q.slice(0, 2).map(Math.round)} ${q.slice(3, 5).map(Math.round)}`);
  }
  return out;
}

class Session {
  /** `inert` is a page whose policy runs no script: no callback fires there, so its frames are waited for from here. */
  constructor(readonly page: Page, readonly rec: Rec, readonly inert = false) {}
  /** Waits for the page to settle and takes its shifts. A document that is still arriving is asked again. */
  async collect(as?: string) {
    if (this.inert) {
      await until(this.page, "document.readyState === 'complete'");
      await this.page.waitForTimeout(100);
    }
    for (const deadline = Date.now() + 20_000; ;) {
      try {
        const shifts = await this.page.evaluate((wait) => __ls.take(wait), !this.inert);
        this.rec.shifts.push(...shifts.map((s) => (as && s.step === "load" ? { ...s, step: as } : s)));
        const wide = await this.page.evaluate(() => __ls.wide());
        if (wide && !this.rec.moves.some((m) => m.endsWith(wide))) this.rec.moves.push(`${as ?? "overflow"}: ${wide}`);
        return;
      } catch (e) {
        if (Date.now() > deadline) throw e;
        await this.page.waitForTimeout(20);
      }
    }
  }
  /** One thing a person does. `after` and `within` name what they asked to move; `query` says the rows change. */
  async step(name: string, act: () => Promise<unknown>, o: StepOpts = {}) {
    try {
      const before = await this.page.evaluate(([n, a, w, q]) => __ls.begin(n as string, a as string, w as string, q as number), [name, o.after, o.within, o.quiet]);
      await act();
      this.rec.moves.push(...moved(name, before, await this.page.evaluate(() => __ls.end()), o.query));
    } catch (e) {
      throw new Error(`at "${name}": ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, { cause: e });
    }
  }
  /** A step that ends on a new document: its load shifts are recorded under the step's name. */
  async go(name: string, act: () => Promise<unknown>) {
    await this.collect();
    await Promise.all([this.page.waitForEvent("framenavigated", (f) => f === this.page.mainFrame()), act()]);
    await this.collect(name);
    await this.shot(name);
  }
  /** With HTMLGATE_UI_SHOTS, the page as it stands, light and dark, at the phone and the desktop width. */
  async shot(state = "") {
    const { page: name, width } = this.rec;
    if (!SHOTS || (width !== 375 && width !== 1280)) return;
    mkdirSync(SHOTS, { recursive: true });
    // Chrome cannot capture a page taller than its largest texture: the first 5000 px say enough.
    const height = Math.min(5000, await this.page.evaluate<number>("document.documentElement.scrollHeight"));
    for (const colorScheme of ["light", "dark"] as const) {
      await this.page.emulateMedia({ colorScheme });
      await this.page.screenshot({ path: join(SHOTS, `${`${name} ${state}`.trim().replace(/[^a-z0-9]+/gi, "-")}-${width}-${colorScheme}.png`), fullPage: true, clip: { x: 0, y: 0, width, height } });
    }
    await this.page.emulateMedia({ colorScheme: null });
    // A full-page capture resizes the viewport: what moved then is the camera's doing.
    await (this.inert ? this.page.waitForTimeout(100) : this.page.evaluate(FRAMES));
    await this.page.evaluate(() => __ls.take(false));
  }
  async done() {
    await this.collect();
    this.rec.ms += Date.now();
    await this.page.close();
  }
}

let browser: Browser;
let landing: { base: string; stop: () => Promise<void> };
const fresh: Instance[] = [];
const recs: Rec[] = [];
const broken: string[] = [];
const big = { slugs: [] as string[], site: "", open: "" };

/** At most `n` pages at once. The six long flows of each width must all hold a slot, or the widths run in turn. */
const gate = (n: number) => {
  let free = n;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((r) => waiting.push(r));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
};
const slot = gate(28);

async function startLanding() {
  const root = join(process.cwd(), "site/public");
  const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp" };
  const ASSETS = { fetch: async (req: Request) => {
    const path = new URL(req.url).pathname;
    for (const [file, status] of [[path.endsWith("/") ? `${path}index.html` : path, 200], ["/404.html", 404]] as const) {
      try {
        return new Response(await readFile(join(root, file)), { status, headers: { "content-type": types[extname(file)] ?? "application/octet-stream" } });
      } catch {}
    }
    return new Response(null, { status: 404 });
  } };
  const env = { ASSETS, SITE_ORIGIN: "https://htmlgate.com", APP_URL: "https://app.htmlgate.com/", PAGE_VIEWS: { writeDataPoint() {} } };
  const server = createServer((req, res) => void (async () => {
    const r = await siteWorker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method }) as never, env as never);
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  })());
  return { base: await listen(server), stop: () => close(server) };
}

// The data a kind fixture leaves out: each value is one a person could publish, or the longest the Instance takes.
const PUBLISHERS = ["bartholomew.fitzgerald@northwind-industries-holdings.example.com", "Aleksandra Wiśniewska-Kowalczyk’s MacBook Pro (work)", "ci"];
const TITLES = [
  "Quarterly reconciliation of every regional ledger, annotated for the audit committee and the external reviewers, with restated figures for Northwind Industries Holdings and its subsidiaries (final v2)",
  "J",
  "Benachrichtigungseinstellungen_Q3_Board_Deck_FINAL_(revised)_v12_[approved_by_legal].pdf",
  "نور الهدى عبد الرحمن: التقرير الربعي",
  "<script>alert(1)</script> &amp; **bold**",
  "🦊 Đặng Thị Ngọc Hân 王秀英",
];
const TAGS: Record<string, string> = {
  team: "design", env: "prod", "customer-feedback-from-enterprise-onboarding": "q3", owner: "aleksandra.wisniewska-kowalczyk",
  source: "https://example.com/workspaces/acme/projects/q3-launch/docs/9f8e7d6c5b4a?tab=comments&filter=unresolved",
  note: "Paramètres de confidentialité et de sécurité ".repeat(6).slice(0, 256), quarter: "q3", status: "needs-review", region: "emea", x: "1",
};
const EMAILS = [
  "bartholomew.fitzgerald@northwind-industries-holdings.example.com", "a@b.test", "first.last+billing-notifications@example.com",
  "ops@sub.department.region.example.test", ...Array.from({ length: 8 }, (_, i) => `reviewer-${i}@example.org`),
];

beforeAll(async () => {
  const jwt = await accessJwt(AUTHOR);
  [browser, landing] = await Promise.all([launchTestBrowser(), startLanding()]);
  // 60 Shares from three Publishers (a token writes 60 times a minute), a token to revoke at each width, and
  // enough others for a second page of tokens; one site. The names are the longest the Instance accepts.
  const tokens = await Promise.all([...PUBLISHERS, ...WIDTHS.map(([w]) => `revoke-${w}`), ...Array.from({ length: 5 }, (_, i) => `spare-${i}`)].map((name) => mintToken(name)));
  const publish = async (i: number, title: string, metadata: Record<string, string>) => {
    const made = await api(tokens[i % 3]!)("POST", "/api/shares", { title, metadata, html: `<!doctype html><title>t</title><h1>Report ${i}</h1>` });
    if (made.status !== 201) throw new Error(`the fixture "${title.slice(0, 40)}" was refused: ${JSON.stringify(made.json)}`);
    return made;
  };
  const made = await Promise.all(Array.from({ length: 54 }, (_, i) => publish(i, `Report ${String(i).padStart(2, "0")}`, i % 3 === 0 ? { team: "finance", env: "prod" } : i % 3 === 1 ? { team: "design" } : {})));
  big.slugs = made.map((r) => r.json.slug as string);
  const call = api(tokens[0]!);
  big.open = big.slugs[0]!;
  const zip = writeZip([{ path: "index.html", data: new TextEncoder().encode("<!doctype html><link rel=stylesheet href=a.css><h1>Site</h1>") }, { path: "a.css", data: new TextEncoder().encode("h1{color:teal}") }]);
  const [site] = await Promise.all([
    fetch(`${base}/api/shares?title=Site`, { method: "POST", headers: { authorization: `Bearer ${tokens[1]}`, "content-type": "application/zip" }, body: zip }),
    call("POST", `/api/shares/${big.open}/visibility`, { public: true }),
    call("PATCH", `/api/shares/${big.slugs[3]}/settings`, { visibility: "private" }),
    call("PUT", `/api/shares/${big.slugs[6]}`, { html: "<!doctype html><title>t</title><h1>Revised</h1>", title: "Report 06" }),
    ...WIDTHS.map((_, i) => call("PATCH", `/api/shares/${big.slugs[10 + i]}/settings`, { emails: EMAILS, tags: TAGS })),
  ]);
  big.site = ((await site.json()) as { slug: string }).slug;
  // The newest rows are the ones on screen: publish the hard ones last, in order.
  const hard: string[] = [];
  for (const [i, title] of TITLES.entries()) hard.push((await publish(i, title, i === 0 ? TAGS : i === 2 ? { team: "design" } : {})).json.slug as string);
  await Promise.all([
    call("PATCH", `/api/shares/${hard[3]}/settings`, { visibility: "restricted", emails: EMAILS }),
    // A count with four digits is out of reach here; these give a column of 0, 1 and 12.
    ...Array.from({ length: 13 }, (_, i) => fetch(`${base}/s/${hard[i < 12 ? 5 : 4]}`, { headers: { "cf-access-jwt-assertion": jwt, "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" } })),
  ]);
}, 60_000);

afterAll(async () => {
  await Promise.all([browser?.close(), landing?.stop(), ...fresh.map((i) => i.stop())]);
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "report.json"), JSON.stringify(recs, null, 1));
  }
});

/** Chrome's score: the worst burst of shifts without recent input, under 1 s apart and 5 s long. Steps stand in for time. */
const score = (shifts: Shift[], all: boolean) => shifts.filter((s) => all || !s.input).reduce((sum, s) => sum + s.value, 0);

async function open(ctx: BrowserContext, width: number, name: string, url: string, app = false, inert = false): Promise<Session> {
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", SLOW);
  await page.addInitScript(PROBE);
  const rec: Rec = { page: name, width, ms: -Date.now(), shifts: [], moves: [] };
  recs.push(rec);
  const s = new Session(page, rec, inert);
  // The script of an Author page arrives after its first paint: hold it until that paint is measured.
  let release = () => {};
  const painted = new Promise<void>((r) => { release = r; });
  if (app) await page.route(/\/assets\/app\.[0-9a-f]+\.js$/, async (route) => { await painted; await route.continue(); });
  await page.goto(url, { waitUntil: app ? "commit" : "load" });
  if (app) {
    await until(page, `document.readyState !== 'loading' && [...document.querySelectorAll('link[rel=stylesheet]')].every((l) => l.sheet) && ${FRAMES}`);
    await s.shot("before its script");
    await s.step("hydrate", async () => { release(); await until(page, "document.querySelector('[data-ui-mounted]')"); });
  } else {
    await s.collect();
  }
  await s.shot();
  return s;
}

/** Search, filter, sort, group, page, every popover and menu, and a read that fails and is retried. */
async function board(s: Session, o: { tags: boolean; api: string; find: string }) {
  const p = s.page, search = p.locator("input[type=search]"), option = (n: number) => p.locator("[role=option]").nth(n);
  const table: StepOpts = { query: true, within: ".hg-table-wrap,.hg-empty-board" };
  // A search waits 180 ms after the last key before it asks.
  const typed: StepOpts = { ...table, quiet: 220 };
  await s.step("search", () => search.fill(o.find), typed);
  await s.step("search: no match", () => search.fill("zzzz-none"), typed);
  await s.step("search: clear", () => p.locator(".hg-input-clear").click(), table);
  const filter = p.locator(".hg-toolbar-controls button[aria-haspopup=listbox]").first();
  await s.step("filter: open", () => filter.click());
  await s.step("filter: pick", () => option(1).click(), table);
  await s.step("filter: open again", () => filter.click());
  await s.step("filter: all", () => option(0).click(), table);
  if (await p.locator(".hg-sort-btn").first().isVisible()) await s.step("sort", () => p.locator(".hg-sort-btn").first().click(), table);
  const group = p.locator(".hg-toolbar-controls button[aria-haspopup=listbox]").nth(1);
  await s.step("group: open", () => group.click());
  await s.step("group: pick", () => option(1).click(), table);
  await s.step("group: collapse", () => p.locator(".hg-group-toggle").first().click(), table);
  await s.step("group: none", async () => { await group.click(); await option(0).click(); }, table);
  await s.step("columns: open", () => p.locator(".hg-columns-btn").click());
  await s.step("columns: hide one", () => p.locator(".hg-check-row").first().click(), table);
  await s.step("columns: show it", () => p.locator(".hg-check-row").first().click(), table);
  await s.step("columns: close", () => p.keyboard.press("Escape"));
  await s.step("rows: open", () => p.locator(".hg-size-trigger").click());
  await s.step("rows: 10", () => option(0).click(), table);
  await s.step("page: next", () => p.locator(".hg-page-next").click(), table);
  await s.step("page: previous", () => p.locator(".hg-page-prev").click(), table);
  // A chosen tag goes into the tag field: what is in that field moves because the person put it there.
  const tagged: StepOpts = { query: true, within: `${table.within},.hg-tag-filter-chips` };
  if (o.tags) {
    await s.step("tags: open", () => p.locator(".hg-combo-trigger").click());
    await s.step("tags: pick", () => option(0).click(), tagged);
    await s.step("tags: remove", () => p.locator(".hg-chip-remove").click(), tagged);
    await s.step("row tag", () => p.locator(".hg-row-tag").first().click(), tagged);
  } else {
    await s.step("filter: pick again", async () => { await filter.click(); await option(1).click(); }, table);
  }
  await s.step("reset", () => p.locator(".hg-btn-ghost").click(), tagged);
  let failing = true;
  await p.route(`**${o.api}?*`, (route) => (failing ? route.fulfill({ status: 503, json: { error: { message: "Unavailable" } } }) : route.continue()));
  await s.step("failed read", async () => { await search.fill(o.find.slice(0, -1)); await p.locator(".hg-query-error button").waitFor(); }, typed);
  failing = false;
  await s.step("retry", () => p.locator(".hg-query-error button").click(), table);
}

async function author(width: number, height: number): Promise<void> {
  const touch = width < 1280;
  const jwt = await accessJwt(AUTHOR);
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { "cf-access-jwt-assertion": jwt } });
  const anon = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const empty = await startInstance(settings(inject("teamUrl")));
  fresh.push(empty);
  // A flow that breaks is a finding of its own; the other pages still report.
  const run = (name: string, flow: () => Promise<void>) => slot(flow).catch((e: unknown) => broken.push(`${name} @${width} broke ${String(e).split("\n")[0]}`));
  const visit = (name: string, url: string, app = false, flow: (s: Session) => Promise<unknown> = async () => {}, from = ctx) =>
    run(name, async () => { const s = await open(from, width, name, url, app, name === "not found"); await flow(s); await s.done(); });
  const mine = big.slugs[10 + WIDTHS.findIndex(([w]) => w === width)]!;
  const land = async (s: Session) => {
    const question = s.page.locator(".faq summary").first();
    await s.step("faq: open", () => question.click(), { after: ".faq summary" });
    await s.step("faq: close", () => question.click(), { after: ".faq summary" });
    await s.step("films: open", () => s.page.locator(".film-picker > summary").click(), { after: ".film-picker > summary" });
    await s.step("films: close", () => s.page.locator(".film-picker > summary").click(), { after: ".film-picker > summary" });
  };
  await Promise.all([
    // An Instance of its own: no Shares and no tokens, then one of each.
    run("empty Instance", async () => {
      let s = await open(ctx, width, "home, 0 Shares", `${empty.base}/`);
      await s.done();
      s = await open(ctx, width, "tokens, empty", `${empty.base}/tokens`);
      await s.step("scope: open", () => s.page.locator(".token-scope summary").click(), { after: ".token-scope summary" });
      await s.step("scope: close", () => s.page.locator(".token-scope summary").click(), { after: ".token-scope summary" });
      await s.go("tokens, just created", async () => { await s.page.locator("#name").fill("laptop"); await s.page.locator("form.create button[type=submit]").click(); });
      await s.step("select the token", () => s.page.locator("#new-token").click());
      const token = await s.page.locator("#new-token").textContent();
      await s.done();
      const one = (await api(token, empty.base)("POST", "/api/shares", { title: "Only report", html: "<!doctype html><title>t</title><h1>One</h1>" })).json.slug as string;
      s = await open(ctx, width, "home, 1 Share", `${empty.base}/`, true);
      await s.step("search", () => s.page.locator("input[type=search]").fill("only"), { query: true, within: ".hg-table-wrap", quiet: 220 });
      await s.go("home, erase asked", async () => { await s.page.locator("#erase-share").fill(one); await s.page.locator("form.create button.danger").click(); });
      await s.go("home, kept", () => s.page.locator(".notice a.button").click());
      await s.done();
    }),
    visit("home, 60 Shares", `${base}/`, true, (s) => board(s, { tags: true, api: "/ui/api/shares", find: "Report 1" })),
    visit("metrics", `${base}/metrics`, true, (s) => board(s, { tags: true, api: "/ui/api/shares", find: "Report 1" })),
    visit("tokens", `${base}/tokens`, true, async (s) => {
      await board(s, { tags: false, api: "/ui/api/tokens", find: "spare" });
      const p = s.page, revoke = p.locator(".hg-btn-danger-ghost").first();
      await s.step("find the token", () => p.locator("input[type=search]").fill(`revoke-${width}`), { query: true, within: ".hg-table-wrap", quiet: 220 });
      await s.step("revoke: open", () => revoke.click());
      await s.shot("revoke asked");
      await s.step("revoke: close", () => p.keyboard.press("Escape"));
      await s.go("tokens, revoked", async () => { await revoke.click(); await p.locator(":popover-open button.danger").click(); });
      await until(p, "document.querySelector('[data-ui-mounted]')");
    }),
    visit("settings", `${base}/shares/${mine}/settings`, true, async (s) => {
      const p = s.page, email = p.locator("#settings-emails-input"), tag = p.locator("#settings-tags-input");
      // A value added or taken out makes its list longer or shorter, which the person asked for. Nothing else may move.
      const emails: StepOpts = { after: "#settings-emails-add" }, tags: StepOpts = { after: "#settings-tags-add" };
      await s.step("restricted", () => p.locator("label.hg-mode-card:has([value=restricted])").click());
      await s.step("email: invalid", async () => { await email.fill("not-an-email"); await email.press("Enter"); });
      await s.step("email: add", async () => { await email.fill("reader@example.test"); await email.press("Enter"); }, emails);
      await s.step("tag: invalid", async () => { await tag.fill("bad key!"); await tag.press("Enter"); });
      await s.step("tag: one too many", async () => { await tag.fill("extra:1"); await tag.press("Enter"); });
      await s.shot("errors");
      await s.step("tag: remove", () => p.locator(".hg-chip-tag .hg-chip-remove").last().click(), tags);
      await s.step("tag: add", async () => { await tag.fill("extra:1"); await tag.press("Enter"); }, tags);
      await s.step("save", () => p.locator(".hg-settings-form button[type=submit]").click());
      await s.step("email: remove", () => p.locator(".hg-chip-email .hg-chip-remove").first().click(), emails);
      await s.step("public", () => p.locator("label.hg-mode-card:has([value=public])").click());
    }),
    visit("viewer, gated", `${base}/s/${big.slugs[6]}`, false, async (s) => {
      for (const menu of ["versions", "confirm"]) {
        await s.step(`${menu}: open`, () => s.page.locator(`details.${menu} summary`).click(), { within: `details.${menu}` });
        await s.step(`${menu}: close`, () => s.page.locator(`details.${menu} summary`).click(), { within: `details.${menu}` });
      }
    }),
    visit("viewer, public", `${base}/p/${big.open}`, false, undefined, anon),
    visit("viewer, site", `${base}/s/${big.site}`),
    visit("not found", `${base}/s/AAAAAAAAAAAA`),
    visit("landing, pt-BR", `${landing.base}/`, false, land, anon),
    visit("landing, en", `${landing.base}/en/`, false, land, anon),
    visit("privacy, pt-BR", `${landing.base}/privacidade/`, false, undefined, anon),
    visit("privacy, en", `${landing.base}/en/privacy/`, false, undefined, anon),
    visit("landing, 404", `${landing.base}/missing`, false, undefined, anon),
  ]);
  await Promise.all([ctx.close(), anon.close()]);
}

test.concurrent.each(WIDTHS)("at %i px nothing moves on load or after a step unless the person asked for it", async (width, height) => {
  await author(width, height);
  const mine = recs.filter((r) => r.width === width);
  console.log(mine.map((r) => `${String(width).padStart(4)} ${r.page.padEnd(22)} ${String(r.ms).padStart(6)} ms  CLS ${score(r.shifts, false).toFixed(4)}  with input ${score(r.shifts, true).toFixed(4)}  shifts ${r.shifts.filter((s) => !s.expected).length}  moved ${r.moves.length}`).join("\n"));
  const found = broken.filter((e) => e.includes(` @${width} `)).concat(mine.flatMap((r) => [
    ...r.shifts.filter((s) => !s.expected).map((s) => `${r.page} @${width} ${s.step}: shift ${s.value.toFixed(4)}${s.input ? " (recent input)" : ""} ${s.nodes.join("; ")}`),
    ...r.moves.map((m) => `${r.page} @${width} ${m}`),
  ]));
  expect(found).toEqual([]);
  // Four widths at once on a slow link take 25 s each on an idle machine and over a minute on a loaded one.
}, 240_000);

// A page whose bytes arrive in two flights. Chrome paints the first flight on its own: a row that is right-aligned or
// centred and only half there is drawn, then drawn again further left when the rest arrives. So each page is cut
// inside such a row and the rest is held back for 300 ms: nothing may be painted before the cut and moved after it.
const NAV = (h: string) => h.lastIndexOf("<a ", h.indexOf("</nav>"));
test("a page that arrives in two pieces paints nothing that moves when the second piece arrives", async () => {
  let cutAt = NAV;
  let cuts = 0;
  const proxy = (upstream: string) => createServer((req, res) => void (async () => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["host", "connection", "accept-encoding"].includes(k))) as Record<string, string>;
    const r = await fetch(upstream + req.url, { headers, redirect: "manual" });
    const body = Buffer.from(await r.arrayBuffer());
    const type = r.headers.get("content-type") ?? "";
    const csp = r.headers.get("content-security-policy");
    res.writeHead(r.status, { "content-type": type, ...(csp ? { "content-security-policy": csp } : {}) });
    const html = type.startsWith("text/html") ? body.toString("utf8") : "";
    const at = html ? cutAt(html) : -1;
    if (at <= 0) return void res.end(body);
    cuts++;
    res.write(html.slice(0, at));
    setTimeout(() => res.end(html.slice(at)), 300);
  })());
  const [app, site] = [proxy(base), proxy(landing.base)];
  const [appBase, siteBase] = await Promise.all([listen(app), listen(site)]);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: { "cf-access-jwt-assertion": await accessJwt(AUTHOR) } });
  const slug = big.slugs[6]!;
  const pages: [name: string, url: string, cut: (h: string) => number][] = [
    ["home, header", `${appBase}/`, NAV],
    ["home, the arrow of New token", `${appBase}/`, (h) => h.indexOf("<svg", h.indexOf('class="actions-row"'))],
    ["home, the board's headings", `${appBase}/`, (h) => h.lastIndexOf("<th ", h.indexOf("</thead>"))],
    ["tokens, header", `${appBase}/tokens`, NAV],
    ["metrics, header", `${appBase}/metrics`, NAV],
    ["settings, header", `${appBase}/shares/${slug}/settings`, NAV],
    ["viewer, bar", `${appBase}/s/${slug}`, (h) => h.indexOf('<span class="ver"')],
    ["landing pt-BR, header", `${siteBase}/`, NAV],
    ["landing en, header", `${siteBase}/en/`, NAV],
    ["privacy pt-BR, header", `${siteBase}/privacidade/`, NAV],
    ["privacy en, header", `${siteBase}/en/privacy/`, NAV],
  ];
  const found: string[] = [];
  try {
    for (const [name, url, cut] of pages) {
      [cutAt, cuts] = [cut, 0];
      const page = await ctx.newPage();
      // The page as its bytes make it: an Author page's script is another matter, measured above.
      await page.route(/\/assets\/app\.[0-9a-f]+\.js$/, (route) => route.abort());
      await page.addInitScript(PROBE);
      await page.goto(url, { waitUntil: "load" });
      const shifts = await page.evaluate(() => __ls.take(true));
      if (cuts !== 1) found.push(`${name}: the page was cut ${cuts} times, not once`);
      found.push(...shifts.map((s) => `${name}: shift ${s.value.toFixed(4)} ${s.nodes.join("; ")}`));
      await page.close();
    }
  } finally {
    await Promise.all([ctx.close(), close(app), close(site)]);
  }
  expect(found).toEqual([]);
}, 60_000);
