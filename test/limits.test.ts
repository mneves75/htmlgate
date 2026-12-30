// Failing closed, the storage cap and the write rate limit. Decisions: #13, #14.
import { describe, expect, test, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/config";
import { AUTHOR, inProcess, PAGE } from "./instance";
import { mintToken, openPost, page } from "./helpers";

// What is missing or malformed for each setting: test/config.test.ts.
test("without one of its settings an Instance answers 503 on every path", async () => {
  const i = await inProcess({ ACCESS_AUD: undefined });
  for (const path of ["/", "/s/AAAAAAAAAAAA", "/s/AAAAAAAAAAAA/raw", "/p/AAAAAAAAAAAA", "/tokens", "/api/shares", "/api/onboard", `/f/${"A".repeat(64)}/`]) {
    const r = await i.call(path, { as: AUTHOR });
    const referrer = path.startsWith("/f/") ? "no-referrer" : "same-origin";
    expect([r.status, r.headers.get("referrer-policy"), ((await r.json()) as any).error?.code], path).toEqual([503, referrer, "server_misconfigured"]);
  }
});

// Publishes that overlap: test/past-bugs.test.ts. How much each kind of Version counts: test/storage-cost.test.ts.
test("the storage cap counts what is stored, an upload in flight, and a due body until cleanup deletes it", async () => {
  const { api, fake } = await inProcess({ STORAGE_LIMIT_BYTES: "2500000" });
  const publish = async (size: number) => (await api("POST", "/api/shares", { html: page("x".repeat(size)), title: "t" })).status;
  expect(await publish(1_000_000)).toBe(201);
  fake.sqlite.exec(`INSERT INTO trash (body_key, size, due_at) VALUES ('bodies/ghost/1', 1000000, ${Date.now() + 3_600_000})`);
  expect(await publish(1_000_000)).toBe(507);
  expect(fake.objects.size).toBe(1);
  expect(await publish(10)).toBe(201);
  fake.sqlite.exec("UPDATE trash SET due_at = 1");
  expect(await publish(1_000_000)).toBe(507);
  // The refusal itself started the cleanup; now the same publish fits.
  expect(fake.rows("SELECT body_key FROM trash")).toEqual([]);
  expect(await publish(1_000_000)).toBe(201);
  expect(await publish(1_000_000)).toBe(507);
});

describe("what the Worker refuses before it does any work", () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

  test("a body that never ends is refused once it passes the cap, without waiting for its end", { timeout: 60_000 }, async () => {
    const overLimit = 6 * 2 * 1024 * 1024 + 64 * 1024 + 1;
    const response = await openPost("/api/shares", {
      authorization: `Bearer ${await mintToken("endless")}`, "content-type": "application/json",
    }, Buffer.alloc(overLimit, "x"));
    expect(response.beforeEnd, "the Worker waited for the upload to end").toBe(true);
    expect(response.status, response.body).toBe(413);
    expect(JSON.parse(response.body).error.code).toBe("html_too_large");
  });

  test("a request of fields alone is read up to exactly 64 KiB, with or without a Content-Length; the largest honest one fits", async () => {
    const i = await inProcess();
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
    const i = await inProcess();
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

  test("a change past the token's rate limit, and every change on an Instance without one; both still read", async () => {
    const i = await inProcess();
    const slug = (await i.api("POST", "/api/shares", { html: PAGE, title: "t" })).json.slug as string;
    const headers = { authorization: `Bearer ${i.token}`, "content-type": "application/json" };
    const go = async (env: Env, method: string, path: string, h: Record<string, string> = headers) => {
      const body = method === "GET" || method === "DELETE" ? undefined : JSON.stringify(path.endsWith("/visibility") ? { public: true } : { html: PAGE, title: "t" });
      const r = await worker.fetch(new Request(i.HOST + path, { method, headers: h, body }), env, ctx);
      return [r.status, ((await r.json()) as any).error?.code, r.headers.get("retry-after")];
    };
    const reads = async (env: Env) => {
      for (const path of ["/api/shares", `/api/shares/${slug}`, "/api/tokens"]) expect((await go(env, "GET", path))[0], path).toBe(200);
    };
    const bare: Env = { ...i.env, WRITE_LIMIT: undefined };
    for (const [method, path] of [["POST", "/api/shares"], ["PUT", `/api/shares/${slug}`], ["PATCH", `/api/shares/${slug}`], ["DELETE", `/api/shares/${slug}`], ["POST", `/api/shares/${slug}/visibility`], ["DELETE", "/api/tokens/aaaaaaaaaaaa"]] as const) {
      expect(await go(bare, method, path), `${method} ${path}`).toEqual([503, "server_misconfigured", null]);
    }
    expect(i.fake.one<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE deleted_at IS NULL AND public = 0").n).toBe(1);
    await reads(bare);
    expect((await go(bare, "POST", "/api/shares", {}))[0]).toBe(401);
    const keys: string[] = [];
    const limited: Env = { ...i.env, WRITE_LIMIT: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: keys.length < 2 }) } };
    expect((await go(limited, "POST", "/api/shares"))[0]).toBe(201);
    expect(await go(limited, "POST", "/api/shares")).toEqual([429, "rate_limited", "60"]);
    await reads(limited);
    const { id } = i.fake.one<{ id: string }>("SELECT id FROM tokens");
    expect(keys).toEqual([id, id]);
  });

  test("the uptime URLs: /api/onboard reads no database, and a missing public slug reads it once", async () => {
    const i = await inProcess();
    let queries = 0;
    let down = true;
    const DB = { prepare: (sql: string) => { queries++; if (down) throw new Error("d1 down"); return i.fake.db.prepare(sql); }, batch: i.fake.db.batch.bind(i.fake.db) } as unknown as D1Database;
    const get = async (path: string) => (await worker.fetch(new Request(i.HOST + path), { ...i.env, DB }, ctx)).status;
    expect([await get("/api/onboard"), queries]).toEqual([200, 0]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await get("/p/aaaaaaaaaaaa")).toBe(500);
    expect(errors.mock.calls[0]![0]).toBe("unhandled");
    errors.mockRestore();
    down = false;
    queries = 0;
    expect([await get("/p/aaaaaaaaaaaa"), queries]).toEqual([404, 1]);
  });
});
