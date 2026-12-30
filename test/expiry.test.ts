// Expiry end to end (plan 008): the default date, a set date, and an expired Share missing on every path until the
// hourly cleanup deletes its bodies. Runs against the real Worker under wrangler dev.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import worker from "../src/index";
import { AUTHOR } from "./instance";
import { startInstance as harness, stopAccess } from "./reviewer-beta10-harness";
import { api, asPerson, base, localObjects, localSql, mintToken, page } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
let call: ReturnType<typeof api>;
beforeAll(async () => {
  call = api(await mintToken("expiry"));
});

const near = (a: number, b: number) => Math.abs(a - b) < 60_000;

describe("the expiry date", () => {
  test("a new Share expires 30 days on by default, and each publish moves a default date forward", async () => {
    const r = await call("POST", "/api/shares", { html: page("a"), title: "default" });
    expect(r.status).toBe(201);
    expect(near(r.json.expires_at, Date.now() + 30 * DAY)).toBe(true);
    await localSql(`UPDATE shares SET expires_at = ${Date.now() + DAY} WHERE slug = '${r.json.slug}'`);
    const put = await call("PUT", `/api/shares/${r.json.slug}`, { html: page("b") });
    expect(near(put.json.expires_at, Date.now() + 30 * DAY)).toBe(true);
  });

  test("a date a Publisher sets stays through later publishes; null is never", async () => {
    const at = Date.now() + 7 * DAY;
    const r = await call("POST", "/api/shares", { html: page("a"), title: "set", expires_at: at });
    expect(r.json.expires_at).toBe(at);
    expect((await call("PUT", `/api/shares/${r.json.slug}`, { html: page("b") })).json.expires_at).toBe(at);
    expect((await call("PATCH", `/api/shares/${r.json.slug}`, { expires_at: null })).json.expires_at).toBeNull();
    expect((await call("PUT", `/api/shares/${r.json.slug}`, { html: page("c") })).json.expires_at).toBeNull();
    expect((await call("GET", `/api/shares/${r.json.slug}`)).json.expires_at).toBeNull();
  });

  test.each([
    ["in the past", () => Date.now() - 1000],
    ["under a minute ahead", () => Date.now() + 10_000],
    ["over ten years ahead", () => Date.now() + 3651 * DAY],
    ["a string", () => "2026-12-31"],
    ["a fraction", () => Date.now() + DAY + 0.5],
  ])("a date %s is refused with invalid_expiry", async (_, at) => {
    const r = await call("POST", "/api/shares", { html: page("x"), title: "bad", expires_at: at() });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe("invalid_expiry");
  });

  test("the viewer shows the date", async () => {
    const at = Date.UTC(2031, 0, 2, 3, 4);
    const r = await call("POST", "/api/shares", { html: page("a"), title: "shown", expires_at: at });
    const html = await (await fetch(`${base}/s/${r.json.slug}`, await asPerson(AUTHOR))).text();
    expect(html).toContain(`<time datetime="${new Date(at).toISOString()}">`);
  });
});

describe("an expired Share", () => {
  test("is missing on every path at once, and the hourly cleanup deletes its bodies", async () => {
    const r = await call("POST", "/api/shares", { html: page("a"), title: "expiring" });
    const slug = r.json.slug as string;
    await call("PUT", `/api/shares/${slug}`, { html: page("b") });
    await call("POST", `/api/shares/${slug}/visibility`, { public: true });
    const before = localObjects();
    await localSql(`UPDATE shares SET expires_at = ${Date.now() - 1000} WHERE slug = '${slug}'`);

    for (const path of [`/s/${slug}`, `/s/${slug}/raw`]) expect((await fetch(base + path, await asPerson(AUTHOR))).status).toBe(404);
    for (const path of [`/p/${slug}`, `/p/${slug}/raw`]) expect((await fetch(base + path)).status).toBe(404);
    for (const p of [`/api/shares/${slug}`, `/api/shares/${slug}/versions`, `/api/shares/${slug}/versions/1`]) {
      const res = await call("GET", p);
      expect(res.status, p).toBe(404);
      expect(res.json.error.code, p).toBe("not_found");
    }
    expect((await call("PUT", `/api/shares/${slug}`, { html: page("c") })).status).toBe(404);
    expect((await call("PATCH", `/api/shares/${slug}`, { title: "no" })).status).toBe(404);
    expect((await call("POST", `/api/shares/${slug}/visibility`, { public: false })).status).toBe(404);
    const listed = await call("GET", "/api/shares?pageSize=200");
    expect(listed.json.data.map((d: any) => d.slug)).not.toContain(slug);

    const cron = await fetch(`${base}/__scheduled?cron=${encodeURIComponent("17 * * * *")}`);
    expect(cron.status).toBe(200);
    // One wrangler call: each takes seconds on a busy host.
    const [after] = await localSql(`SELECT
      (SELECT COUNT(*) FROM versions WHERE slug = '${slug}') AS versions,
      (SELECT deleted_at IS NOT NULL FROM shares WHERE slug = '${slug}') AS deleted,
      (SELECT COUNT(*) FROM trash WHERE body_key LIKE 'bodies/${slug}/%') AS queued`);
    expect(after).toEqual({ versions: 0, deleted: 1, queued: 0 });
    // The cleanup also deletes other due bodies (other tests' pruned Versions), so at least these two are gone.
    expect(localObjects()).toBeLessThanOrEqual(before - 2);
  }, 120_000);
});

test("the record an expired Share leaves keeps who and when, and none of what it said or who could read it", async () => {
  const i = await harness();
  const r = await i.api("POST", "/api/shares", { html: page("a"), title: "Confidential Q4", description: "Private", metadata: { client: "acme" } });
  const slug = r.json.slug as string;
  expect((await i.api("PATCH", `/api/shares/${slug}/settings`, { visibility: "restricted", emails: ["reader@example.test"] })).status).toBe(200);
  i.fake.sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(slug);
  await i.cron();
  const row = i.fake.one<Record<string, unknown>>("SELECT title, description, tags, recipient_emails, expires_at, author, changed_by, deleted_at FROM shares WHERE slug = ?", slug);
  expect(row).toMatchObject({ title: "", description: null, tags: "{}", recipient_emails: "[]", expires_at: null, author: AUTHOR });
  expect(row.changed_by).toBeTruthy();
  expect(row.deleted_at).not.toBeNull();
});

describe("the hourly cleanup says what failed, and still does the rest", () => {
  const controller = { cron: "17 * * * *", scheduledTime: Date.now(), noRetry() {} } as ScheduledController;
  afterAll(stopAccess);

  test.each([
    ["nothing fails", false, false, []],
    ["the purge fails", true, false, ["expire"]],
    ["the trash step fails", false, true, ["trash"]],
    ["both fail", true, true, ["expire", "trash"]],
  ])("%s", async (_name, database, bucket, logged) => {
    const i = await harness();
    i.fake.objects.set("bodies/due/1", new Uint8Array(1));
    i.fake.sqlite.prepare("INSERT INTO trash (body_key, size, due_at) VALUES (?, ?, ?)").run("bodies/due/1", 1, 0);
    i.fake.hooks.failBucketDelete = bucket;
    const env = database ? { ...i.env, DB: { ...i.fake.db, batch: async (all: (D1PreparedStatement & { sql: string })[]) => {
      if (all.some((s) => s.sql.startsWith("UPDATE shares"))) throw new Error("d1 down");
      return i.fake.db.batch(all);
    } } as unknown as D1Database } : i.env;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = worker.scheduled!(controller, env);
    if (database || bucket) await expect(run).rejects.toThrow(database ? "d1 down" : "bucket unavailable");
    else await run;
    expect(errors.mock.calls.filter((c) => c[0] === "scheduled").map((c) => c[1])).toEqual(logged);
    expect(i.fake.objects.has("bodies/due/1")).toBe(bucket);
    errors.mockRestore();
  });
});
