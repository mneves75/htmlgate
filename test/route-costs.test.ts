// What each route costs the person who waits: trips to storage, one after another, and for a page the bytes of a first visit.
// From Brazil one trip is about 150 ms. The ceilings are in docs/perf/budgets.json (D1 trips) and budgets.json (bytes).
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import budgets from "../budgets.json" with { type: "json" };
import worker from "../src/index";
import { writeZip } from "./fixtures/zip";
import { accessJwt, AUTHOR, inProcess, PAGE, VIEWER } from "./instance";

const trips = JSON.parse(readFileSync("docs/perf/budgets.json", "utf8")).passFail.d1WavesPerRoute as Record<string, unknown>;

interface Call { d1: boolean; sql: string; start: number; end: number }

/** The longest chain of calls that each began after the one before it had ended. */
function chain(calls: Call[]): number {
  const depths: number[] = [];
  const sorted = [...calls].sort((a, b) => a.start - b.start);
  for (const call of sorted) depths.push(1 + Math.max(0, ...depths.filter((_, j) => sorted[j]!.end <= call.start)));
  return Math.max(0, ...depths);
}

test("overlapping calls are one trip, and a chain is not hidden by a call that spans it", () => {
  const during = (...spans: [number, number][]) => chain(spans.map(([start, end]) => ({ d1: true, sql: "", start, end })));
  expect([during(), during([0, 20], [0, 21]), during([0, 20], [20, 40]), during([0, 20], [5, 25], [30, 50])]).toEqual([0, 1, 2, 2]);
  expect(during([0, 20], [20, 40], [40, 60], [0, 55])).toBe(3);
});

type Statement = { sql: string; bind: (...values: unknown[]) => Statement } & Record<"run" | "all" | "first", () => Promise<unknown>>;

/** The same database and bucket, 20 ms away, with a record of every call. */
function farAway(env: { DB: D1Database; BODIES: R2Bucket }, calls: Call[]) {
  const db = env.DB as unknown as { prepare: (sql: string) => Statement; batch: (statements: Statement[]) => Promise<unknown> };
  const bucket = env.BODIES as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = new WeakMap<Statement, Statement>();
  const slow = async <T>(d1: boolean, sql: string, run: () => Promise<T>): Promise<T> => {
    const call = { d1, sql: sql.replace(/\s+/g, " ").trim(), start: performance.now(), end: Infinity };
    calls.push(call);
    await new Promise((r) => setTimeout(r, 20));
    return run().finally(() => { call.end = performance.now(); });
  };
  const wrap = (s: Statement): Statement => {
    const far = {
      sql: s.sql, bind: (...values: unknown[]) => wrap(s.bind(...values)),
      run: () => slow(true, s.sql, () => s.run()), all: () => slow(true, s.sql, () => s.all()), first: () => slow(true, s.sql, () => s.first()),
    };
    real.set(far, s);
    return far;
  };
  env.DB = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (statements: Statement[]) => slow(true, statements.map((s) => s.sql).join("\n  "), () => db.batch(statements.map((s) => real.get(s)!))),
  } as unknown as D1Database;
  env.BODIES = Object.fromEntries(Object.keys(bucket).map((name) => [name, (...args: unknown[]) => slow(false, name, () => bucket[name]!(...args))])) as unknown as R2Bucket;
}

/** Text on the wire: Brotli at the quality the runtime uses. */
const sent = (text: string) => brotliCompressSync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length;

describe("every route", async () => {
  // The same slugs, ids and dates every time, and a millisecond between two Shares, so that they always come in the same
  // order: without this the bytes of a page differ by eighty from run to run, and by a few from day to day. The database
  // has the same clock, or every Share here has ended a week from now.
  vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
  let seed = 1;
  vi.spyOn(crypto, "getRandomValues").mockImplementation((into) => {
    const bytes = into as unknown as Uint8Array;
    for (let at = 0; at < bytes.length; at++) bytes[at] = (seed = Math.imul(seed, 1_103_515_245) + 12_345) >>> 16;
    return into;
  });
  const i = await inProcess({ ALLOWLIST: VIEWER });
  i.fake.sqlite.function("unixepoch", { varargs: true }, () => Date.now() / 1000);
  const publish = async (body: unknown, path = "/api/shares", headers?: Record<string, string>) => {
    vi.setSystemTime(Date.now() + 1);
    const made = await i.api("POST", path, body, headers);
    if (made.status !== 201) throw new Error(`publish answered ${made.status}`);
    return made.json.slug as string;
  };
  const open = await publish({ html: PAGE, title: "Public" }), gated = await publish({ html: PAGE, title: "Gated" });
  await i.api("POST", `/api/shares/${open}/visibility`, { public: true });
  for (let v = 0; v < 3; v++) await i.api("PUT", `/api/shares/${gated}`, { html: PAGE + v });
  await publish(writeZip([{ path: "index.html", data: new TextEncoder().encode(PAGE) }]), "/api/shares?title=Site", i.zipHeaders);
  // One full page of a board, with a quarter of views to add up.
  for (let k = 0; k < 47; k++) await publish({ html: PAGE, title: `Weekly report ${k}`, metadata: { team: ["design", "sales", "support"][k % 3] } });
  for (let d = 0; d < 90; d++) {
    const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
    i.fake.sqlite.prepare("INSERT INTO share_views (slug, day, views) VALUES (?, ?, 3), (?, ?, 5)").run(gated, day, open, day);
  }
  const frame = async (path: string, as?: string) => /<iframe[^>]* src="([^"]+)"/.exec(await (await i.call(path, { as })).text())![1]!.replaceAll("&amp;", "&");
  const gatedFrame = await frame(`/s/${gated}`, AUTHOR), openFrame = await frame(`/p/${open}`);

  const calls: Call[] = [];
  farAway(i.env, calls);

  type Asked = RequestInit & { as?: string };
  const page = { headers: { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" } };
  const api = (method: string, body?: unknown): Asked => ({ method, headers: { authorization: `Bearer ${i.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const revision = () => i.fake.one<{ now: string }>("SELECT public || COALESCE(read_scope, '') || recipient_emails || tags AS now FROM shares WHERE slug = ?", gated).now;
  const form = (fields: Record<string, string>): Asked => ({ as: AUTHOR, method: "POST", headers: { origin: i.HOST }, body: new URLSearchParams({ emails: "", tags: "{}", ...fields }) });
  const change = (fields: Record<string, unknown>): Asked => ({ as: AUTHOR, method: "PATCH", headers: { origin: i.HOST, "content-type": "application/json" }, body: JSON.stringify(fields) });
  const share = `/api/shares/${gated}`;
  const routes: Record<string, [status: number, path: string, () => Asked]> = {
    "GET /": [200, "/", () => ({ ...page, as: AUTHOR })],
    "GET / (Viewer)": [200, "/", () => ({ ...page, as: VIEWER })],
    "GET /metrics": [200, "/metrics", () => ({ ...page, as: AUTHOR })],
    "GET /tokens": [200, "/tokens", () => ({ ...page, as: AUTHOR })],
    "GET /shares/<slug>/settings": [200, `/shares/${gated}/settings`, () => ({ ...page, as: AUTHOR })],
    "POST /shares/<slug>/settings": [303, `/shares/${gated}/settings`, () => form({ visibility: "gated", revision: revision() })],
    "POST /shares/<slug>/settings (conflict)": [409, `/shares/${gated}/settings`, () => form({ visibility: "public", revision: "1" })],
    "PATCH /shares/<slug>/settings": [200, `/shares/${gated}/settings`, () => change({ visibility: "gated", emails: [], tags: { demo: "yes" }, expectedRevision: revision() })],
    "PATCH /shares/<missing>/settings": [404, "/shares/zzzzzzzzzzzz/settings", () => change({ tags: { demo: "yes" }, expectedRevision: revision() })],
    "GET /s/<slug>": [200, `/s/${gated}`, () => ({ ...page, as: AUTHOR })],
    "GET /s/<slug>/raw": [200, gatedFrame, () => ({ as: AUTHOR })],
    "GET /s/<slug>/pdf": [200, `/s/${gated}/pdf`, () => ({ as: AUTHOR })],
    "GET /p/<slug>": [200, `/p/${open}`, () => page],
    "GET /p/<slug>/raw": [200, openFrame, () => ({})],
    "GET /p/<slug>/pdf": [200, `/p/${open}/pdf`, () => ({})],
    "GET /p/<missing>": [404, "/p/zzzzzzzzzzzz", () => page],
    "GET /api/shares": [200, "/api/shares", () => api("GET")],
    "GET /api/shares/<slug>": [200, share, () => api("GET")],
    "GET /api/shares/<slug>/settings": [200, `${share}/settings`, () => api("GET")],
    "GET /api/shares/<slug>/versions": [200, `${share}/versions`, () => api("GET")],
    "POST /api/shares": [201, "/api/shares", () => api("POST", { html: PAGE, title: "New" })],
    "PUT /api/shares/<slug>": [200, share, () => api("PUT", { html: `${PAGE}x` })],
    "PATCH /api/shares/<slug>": [200, share, () => api("PATCH", { title: "Renamed" })],
    "PATCH /api/shares/<slug>/settings": [200, `${share}/settings`, () => api("PATCH", { tags: { demo: "yes" } })],
    "POST /api/shares/<slug>/visibility": [200, `/api/shares/${open}/visibility`, () => api("POST", { public: true })],
  };

  const pages = Object.keys(routes).filter((key) => "sec-fetch-dest" in (routes[key]![2]().headers ?? {}));
  const ceilings: Record<string, number> = budgets.pages;

  test("has a ceiling, and no ceiling is left over", () => {
    expect(Object.keys(trips).filter((key) => typeof trips[key] === "number").sort()).toEqual(Object.keys(routes).sort());
    expect(Object.keys(ceilings).sort()).toEqual(pages.sort());
  });

  test.for(Object.entries(routes))("%s", async ([key, [status, path, asked]]) => {
    const { as, headers, ...init } = asked();
    const signedIn: Record<string, string> = as ? { "cf-access-jwt-assertion": await accessJwt(as) } : {};
    const later: Promise<unknown>[] = [];
    i.fake.sqlite.prepare("UPDATE tokens SET last_used_at = NULL").run();
    calls.length = 0;
    const ctx = { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
    const res = await worker.fetch(new Request(i.HOST + path, { ...init, headers: { ...signedIn, ...headers as Record<string, string> }, redirect: "manual" }), i.env, ctx);
    const text = await res.text();
    const waited = calls.filter((call) => Number.isFinite(call.end));
    await Promise.allSettled(later);
    expect(res.status).toBe(status);
    const d1 = waited.filter((call) => call.d1);
    expect(chain(d1), `D1, one after another:\n  ${d1.map((call) => call.sql).join("\n  ")}`).toBeLessThanOrEqual(trips[key] as number);
    // R2 is asked for a framed body while D1 decides who may read it, so a reader waits for one of them and not for both.
    if (key.endsWith("/raw")) expect(chain(waited)).toBe(1);
    // A reader's home needs nothing at all, not even in the background.
    if (key === "GET / (Viewer)") expect(calls).toEqual([]);

    if (!pages.includes(key)) return;
    let bytes = sent(text);
    for (const [, file] of text.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)) {
      const asset = await i.call(file!, { as });
      expect(asset.status, file).toBe(200);
      bytes += sent(await asset.text());
    }
    expect(bytes, "the bytes of a first visit: the page, its stylesheet and its script").toBeLessThanOrEqual(ceilings[key]!);
  });
});
