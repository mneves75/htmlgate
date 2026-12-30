// Failing closed, the storage cap and the write rate limit. Decisions: #13, #14.
import { afterAll, beforeAll, describe, expect, inject, test, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/config";
import { AUTHOR, settings, startInstance, type Instance } from "./instance";
import { PAGE, startInstance as harness, stopAccess } from "./reviewer-beta10-harness";
import { api, asPerson, mintToken, openPost, page } from "./helpers";

const teamUrl = inject("teamUrl");
const extra: Instance[] = [];
afterAll(() => Promise.all(extra.map((i) => i.stop())));

describe("an Instance missing its settings fails closed", () => {
  let bare: Instance;
  beforeAll(async () => {
    bare = await startInstance({});
    extra.push(bare);
  });

  test.each(["/", "/s/AAAAAAAAAAAA", "/s/AAAAAAAAAAAA/raw", "/p/AAAAAAAAAAAA", "/tokens", "/api/shares"])("%s answers 503 server_misconfigured", async (p) => {
    const r = await fetch(bare.base + p, await asPerson(AUTHOR));
    expect(r.status).toBe(503);
    expect(((await r.json()) as any).error.code).toBe("server_misconfigured");
  });

  test("a ticket path on a misconfigured Instance still answers with no-referrer", async () => {
    const r = await fetch(bare.base + "/f/" + "A".repeat(64) + "/");
    expect(r.status).toBe(503);
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("an Access team URL over plain http fails closed, except on a local test host", async () => {
    const plain = await startInstance(settings(teamUrl, { ACCESS_TEAM_URL: "http://team.example.com" }));
    extra.push(plain);
    expect((await fetch(plain.base + "/", await asPerson(AUTHOR))).status).toBe(503);
  });

  test("a malformed Allowlist is missing settings too, not an empty one", async () => {
    const odd = await startInstance(settings(teamUrl, { ALLOWLIST: "not-an-email" }));
    extra.push(odd);
    expect((await fetch(odd.base + "/", await asPerson(AUTHOR))).status).toBe(503);
  });
});

describe("the storage cap", () => {
  test("a publish that would pass the Instance's cap is refused with quota_exceeded", { timeout: 60_000 }, async () => {
    const small = await startInstance(settings(teamUrl, { STORAGE_LIMIT_BYTES: String(2_500_000) }));
    extra.push(small);
    const base = small.base;
    const res = await fetch(`${base}/tokens`, await asPerson(AUTHOR, {
      method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "name=quota",
    }));
    const token = /<code id="new-token">(hg_[A-Za-z0-9]+)<\/code>/.exec(await res.text())![1]!;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const big = page("x".repeat(1_000_000));
    const post = () => fetch(`${base}/api/shares`, { method: "POST", headers, body: JSON.stringify({ html: big, title: "big" }) });
    expect((await post()).status).toBe(201);
    expect((await post()).status).toBe(201);
    const third = await post();
    expect(third.status).toBe(507);
    expect(((await third.json()) as any).error.code).toBe("quota_exceeded");
  });

  test("an upload in flight counts toward the cap, and so does a due body until cleanup deletes it", { timeout: 60_000 }, async () => {
    const small = await startInstance(settings(teamUrl, { STORAGE_LIMIT_BYTES: String(2_500_000) }));
    extra.push(small);
    const call = api(await mintToken("ledger", small.base), small.base);
    const publish = (n: number) => call("POST", "/api/shares", { html: page("x".repeat(n)), title: "t" });
    await small.sql(`INSERT INTO trash (body_key, size, due_at) VALUES ('bodies/ghost/reserved', 2000000, ${Date.now() + 3_600_000})`);
    expect((await publish(1_000_000)).status).toBe(507);
    expect(small.objects()).toBe(0);
    expect((await publish(10)).status).toBe(201);
    await small.sql("DELETE FROM trash");
    await small.sql("INSERT INTO trash (body_key, size, due_at) VALUES ('bodies/ghost/due', 2000000, 1)");
    expect((await publish(1_000_000)).status).toBe(507);
    // The refusal itself starts the cleanup; then the same publish fits.
    await small.settled();
    expect(await small.sql("SELECT body_key FROM trash WHERE body_key = 'bodies/ghost/due'")).toEqual([]);
    expect((await publish(1_000_000)).status).toBe(201);
  });

  test("concurrent publishes cannot pass the cap together: the room is checked inside the write", { timeout: 60_000 }, async () => {
    const small = await startInstance(settings(teamUrl, { STORAGE_LIMIT_BYTES: String(2_500_000) }));
    extra.push(small);
    const base = small.base;
    const res = await fetch(`${base}/tokens`, await asPerson(AUTHOR, {
      method: "POST", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "name=race",
    }));
    const token = /<code id="new-token">(hg_[A-Za-z0-9]+)<\/code>/.exec(await res.text())![1]!;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const big = page("y".repeat(1_000_000));
    const first = await fetch(`${base}/api/shares`, { method: "POST", headers, body: JSON.stringify({ html: big, title: "first" }) });
    const { slug } = (await first.json()) as { slug: string };
    // One slot of room is left; six creates and six new Versions race for it.
    const racing = await Promise.all([
      ...Array.from({ length: 6 }, () => fetch(`${base}/api/shares`, { method: "POST", headers, body: JSON.stringify({ html: big, title: "race" }) })),
      ...Array.from({ length: 6 }, () => fetch(`${base}/api/shares/${slug}`, { method: "PUT", headers, body: JSON.stringify({ html: big }) })),
    ]);
    const codes = racing.map((r) => r.status);
    expect(codes.filter((c) => c === 200 || c === 201).length, codes.join(",")).toBeLessThanOrEqual(1);
    expect(codes.every((c) => [200, 201, 507].includes(c)), codes.join(",")).toBe(true);
    // Every refused create left no Share behind, and every refused Version left the Share on a Version it has.
    const list = (await (await fetch(`${base}/api/shares`, { headers })).json()) as { data: { slug: string }[] };
    expect(list.data.length).toBe(1 + codes.filter((c) => c === 201).length);
    const versions = (await (await fetch(`${base}/api/shares/${slug}/versions`, { headers })).json()) as { data: { n: number }[] };
    const latest = ((await (await fetch(`${base}/api/shares/${slug}`, { headers })).json()) as { latest_version: number }).latest_version;
    expect(versions.data.map((v) => v.n)).toContain(latest);
  });
});

describe("request bodies", () => {
  test("a body that never ends is refused once it passes the cap, without waiting for its end", { timeout: 60_000 }, async () => {
    const token = await mintToken("endless");
    const overLimit = 6 * 2 * 1024 * 1024 + 64 * 1024 + 1;
    const response = await openPost("/api/shares", {
      authorization: `Bearer ${token}`, "content-type": "application/json",
    }, Buffer.alloc(overLimit, "x"));
    expect(response.beforeEnd, "the Worker waited for the upload to end").toBe(true);
    expect(response.status, response.body).toBe(413);
    expect(JSON.parse(response.body).error.code).toBe("html_too_large");
  });
});

describe("the write rate limit", () => {
  test("a token gets 429 with Retry-After after 60 changes in a minute, and reads still work", { timeout: 60_000 }, async () => {
    // Miniflare resets its bucket at each wall-clock minute. Only a burst that
    // actually straddles that boundary needs a fresh token and another window.
    const minute = () => Math.floor(Date.now() / 60_000);
    for (let attempt = 0; attempt < 2; attempt++) {
      const call = api(await mintToken("busy"));
      const start = minute();
      const created = await call("POST", "/api/shares", { html: page("0"), title: "busy" });
      expect(created.status).toBe(201);
      const path = `/api/shares/${created.json.slug}`;
      for (let i = 1; i < 60; i += 4) {
        const answers = await Promise.all(Array.from({ length: Math.min(4, 60 - i) }, (_, k) =>
          call("PATCH", path, { title: "busy " + (i + k) })));
        for (const answer of answers) expect(answer.status).toBe(200);
      }
      const limited = await call("PATCH", path, { title: "write 61" });
      if (limited.status === 200 && minute() !== start && attempt === 0) continue;
      expect(limited.status).toBe(429);
      expect(limited.json.error.code).toBe("rate_limited");
      expect(limited.headers.get("retry-after")).toBe("60");
      expect((await call("GET", path)).status).toBe(200);
      return;
    }
  });
});

describe("what the Worker refuses before it does any work", () => {
  afterAll(stopAccess);
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  test("a request of fields alone is read up to exactly 64 KiB, with or without a Content-Length; the largest honest one fits", async () => {
    const i = await harness();
    const slug = (await i.api("POST", "/api/shares", { html: PAGE, title: "t" })).json.slug as string;
    const headers = { authorization: `Bearer ${i.token}`, "content-type": "application/json" };
    const patch = (body: BodyInit) => i.call(`/api/shares/${slug}`, { method: "PATCH", headers, body, duplex: "half" } as RequestInit);
    // Every character as a six-byte escape, as Python's json.dumps sends it.
    const esc = (n: number) => '"' + "\\u00e9".repeat(n) + '"';
    const keys = Array.from({ length: 10 }, (_, n) => String.fromCharCode(97 + n).repeat(64));
    expect((await patch(`{"title":${esc(200)},"description":${esc(500)},"metadata":{${keys.map((k) => `"${k}":${esc(256)}`).join(",")}}}`)).status).toBe(200);
    const padded = (n: number) => '{"title":"x"}' + " ".repeat(n - 13);
    expect((await patch(padded(65536))).status).toBe(200);
    for (const body of [padded(65537), new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(new TextEncoder().encode(padded(65537))); c.close(); } })]) {
      const over = await patch(body);
      expect(over.status).toBe(413);
      expect(((await over.json()) as any).error.code).toBe("body_too_large");
    }
    const seen = await i.api("POST", `/api/shares/${slug}/visibility`, { public: true, pad: "x".repeat(70 * 1024) });
    expect(seen.status).toBe(413);
  });

  test("a PUT to a missing, deleted or expired Share is the same 404 whatever its body, which is not read", async () => {
    const i = await harness();
    const publish = async () => (await i.api("POST", "/api/shares", { html: PAGE, title: "t" })).json.slug as string;
    const gone = await publish();
    expect((await i.api("DELETE", `/api/shares/${gone}`)).status).toBe(204);
    const expired = await publish();
    i.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(expired);
    const answers = new Set<string>();
    for (const slug of ["AAAAAAAAAAAA", gone, expired]) {
      for (const [body, headers] of [[{ html: PAGE }, {}], [{ title: "" }, {}], [{ html: "a".repeat(2 * 1024 * 1024 + 1) }, {}], [new TextEncoder().encode("PK no"), i.zipHeaders]] as const) {
        const r = await i.api("PUT", `/api/shares/${slug}`, body, headers);
        expect(r.status).toBe(404);
        answers.add(r.text);
      }
    }
    expect(answers.size).toBe(1);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => { c.enqueue(new Uint8Array(1024)); if (++pulled > 50) c.close(); } });
    const r = await i.call("/api/shares/AAAAAAAAAAAA", { method: "PUT", headers: { authorization: `Bearer ${i.token}`, ...i.zipHeaders }, body: endless, duplex: "half" } as RequestInit);
    expect([r.status, pulled <= 2]).toEqual([404, true]);
  });

  test("without its rate limit an Instance refuses every change and still reads; the limit is keyed by the token", async () => {
    const i = await harness();
    const slug = (await i.api("POST", "/api/shares", { html: PAGE, title: "t" })).json.slug as string;
    const headers = { authorization: `Bearer ${i.token}`, "content-type": "application/json" };
    const go = (env: Env, method: string, path: string, body?: unknown, h: Record<string, string> = headers) =>
      worker.fetch!(new Request(i.HOST + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }) as never, env, ctx);
    const bare: Env = { ...i.env, WRITE_LIMIT: undefined };
    for (const [method, path] of [["POST", "/api/shares"], ["PUT", `/api/shares/${slug}`], ["PATCH", `/api/shares/${slug}`], ["DELETE", `/api/shares/${slug}`], ["POST", `/api/shares/${slug}/visibility`], ["DELETE", "/api/tokens/aaaaaaaaaaaa"]] as const) {
      const r = await go(bare, method, path, method === "DELETE" ? undefined : { html: PAGE, title: "t", public: true });
      expect(r.status, `${method} ${path}`).toBe(503);
      expect(((await r.json()) as any).error.code).toBe("server_misconfigured");
    }
    expect(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE deleted_at IS NULL AND public = 0").n).toBe(1);
    for (const path of ["/api/shares", `/api/shares/${slug}`, "/api/tokens"]) expect((await go(bare, "GET", path)).status, path).toBe(200);
    expect((await go(bare, "POST", "/api/shares", { html: PAGE, title: "t" }, {})).status).toBe(401);
    const keys: string[] = [];
    const limited: Env = { ...i.env, WRITE_LIMIT: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length < 2 }) } as unknown as RateLimit };
    expect((await go(limited, "POST", "/api/shares", { html: PAGE, title: "t" })).status).toBe(201);
    expect((await go(limited, "POST", "/api/shares", { html: PAGE, title: "t" })).status).toBe(429);
    expect(keys).toEqual([keys[0], keys[0]]);
  });

  test("the uptime URLs: /api/onboard reads no database, and a missing public slug reads it once", async () => {
    const i = await harness();
    let queries = 0;
    let down = true;
    const DB = { prepare: (sql: string) => { queries++; if (down) throw new Error("d1 down"); return i.fake.db.prepare(sql); }, batch: i.fake.db.batch.bind(i.fake.db) } as unknown as D1Database;
    const get = async (path: string, env: Env = { ...i.env, DB }) => (await worker.fetch!(new Request(i.HOST + path) as never, env, ctx)).status;
    expect([await get("/api/onboard"), queries]).toEqual([200, 0]);
    expect(await get("/api/onboard", { ...i.env, ACCESS_TEAM_URL: undefined } as Env)).toBe(503);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await get("/p/aaaaaaaaaaaa")).toBe(500);
    expect(errors.mock.calls[0]![0]).toBe("unhandled");
    errors.mockRestore();
    down = false;
    queries = 0;
    expect([await get("/p/aaaaaaaaaaaa"), queries]).toEqual([404, 1]);
  });
});
