// When a Share ends (plan 008): the date it gets, what a passed date closes at once, and what the hourly cleanup leaves of it.
import { describe, expect, test, vi } from "vitest";
import worker from "../src/index";
import { Store } from "../src/store";
import { fakeEnv } from "./fake-env";
import { inProcess, PAGE } from "./instance";
import { aPage, AUTHOR, BY, full, storeEnv } from "./model-world";

const DAY = 24 * 60 * 60 * 1000;

describe("the date", () => {
  test("is 30 days after the last publish; one that a Publisher sets stays, and null is never", async () => {
    const { api, call, fake } = await inProcess();
    const inDays = (r: { json: any }) => (r.json.expires_at - Date.now()) / DAY;
    const made = await api("POST", "/api/shares", { html: PAGE, title: "t" });
    const path = `/api/shares/${made.json.slug}`;
    expect(inDays(made)).toBeCloseTo(30, 3);
    fake.sqlite.prepare("UPDATE shares SET expires_at = ?").run(Date.now() + DAY);
    expect(inDays(await api("PUT", path, { html: PAGE }))).toBeCloseTo(30, 3);

    const at = Date.UTC(2031, 0, 2, 3, 4);
    expect((await api("PATCH", path, { expires_at: at })).json.expires_at).toBe(at);
    expect((await api("PUT", path, { html: PAGE })).json.expires_at).toBe(at);
    expect(await (await call(`/s/${made.json.slug}`, { as: AUTHOR })).text()).toContain('<time datetime="2031-01-02T03:04:00.000Z">');
    expect((await api("PUT", path, { html: PAGE, expires_at: null })).json.expires_at).toBeNull();
    expect((await api("PUT", path, { html: PAGE })).json.expires_at).toBeNull();

    const never = await inProcess({ EXPIRY_DAYS: "0" });
    expect((await never.api("POST", "/api/shares", { html: PAGE, title: "t" })).json.expires_at).toBeNull();
  });

  test("is refused in the past, too near, too far, or when it is not a whole number", async () => {
    const { api } = await inProcess();
    for (const at of [Date.now() - 1000, Date.now() + 10_000, Date.now() + 3651 * DAY, "2026-12-31", Date.now() + DAY + 0.5]) {
      const r = await api("POST", "/api/shares", { html: PAGE, title: "bad", expires_at: at });
      expect([r.status, r.json.error?.code], String(at)).toEqual([400, "invalid_expiry"]);
    }
  });

  test("stays never through the next publish of a Share older than expiry itself", async () => {
    const now = Date.now();
    const env = fakeEnv({
      before: "0004_expiry_and_sites.sql",
      seed: (db) => db.exec(`
        INSERT INTO drops (slug, author, title, tags, public, latest_version, created_at, updated_at, changed_by, changed_at)
          VALUES ('OldShare0001', '${AUTHOR}', 'old', '{}', 0, 1, ${now}, ${now}, 'tok', ${now});
        INSERT INTO versions (slug, n, body_key, size, created_at, token_id) VALUES ('OldShare0001', 1, 'bodies/OldShare0001/a', 1, ${now}, 'tok')`),
    });
    env.sqlite.exec(`INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('${BY}', '${AUTHOR}', 't', 'd', 0)`);
    const next = aPage("OldShare0001", { expiry: { at: now + 30 * DAY, set: false } });
    expect(await new Store(env.db, env.bucket).addVersion(next)).toMatchObject({ latest_version: 2, expires_at: null });
  });

  // The Version's INSERT was admitted while the Share lived; then the clock passes its date.
  test("that passes between two statements of a publish cannot split it", async () => {
    const { store, sqlite, hooks, rows } = storeEnv();
    await store.createShare({ ...aPage("Split0000001"), title: "t" });
    hooks.between = (i, sql) => {
      if (i === 0 && sql.startsWith("INSERT INTO versions")) sqlite.exec("UPDATE shares SET expires_at = 1");
    };
    expect(await store.addVersion(aPage("Split0000001", { expiry: { at: Date.now() + 1000, set: true } }))).toMatchObject({ latest_version: 2 });
    expect(rows("SELECT latest_version, (SELECT MAX(n) FROM versions) AS newest FROM shares")).toEqual([{ latest_version: 2, newest: 2 }]);
  });
});

test("an expired Share is missing everywhere and refuses every change, and the cleanup leaves only who and when", async () => {
  const { api, call, cron, fake } = await inProcess();
  const { slug } = (await api("POST", "/api/shares", { html: PAGE, title: "Confidential", description: "Private", metadata: { client: "acme" } })).json;
  const share = `/api/shares/${slug}`;
  await api("PUT", share, { html: PAGE });
  await api("POST", `${share}/visibility`, { public: true });
  const pages = [...["", "/raw", "/pdf"].flatMap((at) => [`/s/${slug}${at}`, `/p/${slug}${at}`]), `/p/${slug}/card.jpg`, `/shares/${slug}/settings`];
  for (const path of pages) expect((await call(path, { as: AUTHOR })).status, path).toBe(200);
  const kept = () => fake.one("SELECT title, public, latest_version, expires_at, deleted_at FROM shares");

  fake.sqlite.prepare("UPDATE shares SET expires_at = ?").run(Date.now() - 1000);
  const before = kept();
  for (const path of pages) expect((await call(path, { as: AUTHOR })).status, path).toBe(404);
  for (const [method, path, body] of [
    ["GET", share], ["GET", `${share}/versions`], ["GET", `${share}/versions/1`], ["GET", `${share}/settings`], ["DELETE", share], ["POST", `${share}/clone`, {}],
    ["PUT", share, { html: PAGE }], ["PATCH", share, { title: "changed", expires_at: null }], ["PATCH", `${share}/settings`, { visibility: "private" }], ["POST", `${share}/visibility`, { public: false }],
  ] as [string, string, unknown?][]) {
    const r = await api(method, path, body);
    expect([r.status, r.json?.error?.code], `${method} ${path}`).toEqual([404, "not_found"]);
  }
  expect((await api("GET", "/api/shares")).json.data).toEqual([]);
  expect(await (await call("/", { as: AUTHOR })).text()).toContain("No Shares yet");
  expect(kept()).toEqual(before);

  fake.sqlite.exec(`UPDATE shares SET public = 0, read_scope = 'restricted', recipient_emails = '["reader@example.test"]'`);
  await cron();
  expect([fake.objects.size, fake.rows("SELECT * FROM versions"), fake.rows("SELECT * FROM trash")]).toEqual([0, [], []]);
  expect(fake.one("SELECT title, description, tags, recipient_emails, expires_at, author, changed_by IS NOT NULL AS who, deleted_at > 0 AS ended FROM shares"))
    .toEqual({ title: "", description: null, tags: "{}", recipient_emails: "[]", expires_at: null, author: AUTHOR, who: 1, ended: 1 });
});

describe("the cleanup", () => {
  test("purges expired Shares 50 at a time until none is left, and only those", async () => {
    const { store, sqlite, objects, rows } = storeEnv();
    const LIVE = "Live00000001", now = Date.now() - 60_000;
    const expired = Array.from({ length: 53 }, (_, i) => `Old${String(i).padStart(9, "0")}`);
    for (const slug of [...expired, LIVE]) {
      await store.createShare({ ...aPage(slug, { now }), title: "t" });
      await store.countView(slug, "2026-01-01");
    }
    await store.addVersion(aPage(expired[1]!, { now }));
    await store.deleteShare(AUTHOR, expired[0]!, full(), now + 2);
    // All at one moment: the order of ties may not lose any.
    sqlite.exec(`UPDATE shares SET expires_at = ${now + 10} WHERE slug != '${LIVE}'`);

    const rounds = [await store.expire(now + 20), await store.expire(now + 20), await store.expire(now + 20)];
    expect(rounds.map((slugs) => slugs.length)).toEqual([50, 3, 0]);
    expect(rounds.flat().sort()).toEqual(expired);
    // One that its Publisher had deleted keeps that moment.
    expect(rows("SELECT deleted_at, COUNT(*) AS n FROM shares GROUP BY 1 ORDER BY 1")).toEqual([{ deleted_at: null, n: 1 }, { deleted_at: now + 2, n: 1 }, { deleted_at: now + 10, n: 52 }]);
    for (let i = 0; i < 3; i++) await store.emptyTrash();
    expect([...objects.keys()]).toEqual([expect.stringContaining(LIVE)]);
    expect([rows("SELECT slug FROM versions"), rows("SELECT slug FROM share_views"), rows("SELECT body_key FROM trash")]).toEqual([[{ slug: LIVE }], [{ slug: LIVE }], []]);
  });

  test("purges a Share left without a Version, which some old ones are", async () => {
    const { store, sqlite, rows } = storeEnv();
    sqlite.exec(`INSERT INTO shares (slug, author, title, latest_version, created_at, updated_at, changed_by, changed_at, expires_at, expiry_set) VALUES ('Legacy000001', '${AUTHOR}', 'legacy', 1, 1, 1, '${BY}', 1, 2, 1)`);
    expect(await store.expire(Date.now())).toEqual(["Legacy000001"]);
    expect(rows("SELECT deleted_at, title FROM shares")).toEqual([{ deleted_at: 2, title: "" }]);
  });

  test.each([
    ["nothing fails", false, false, []],
    ["the purge fails", true, false, ["expire"]],
    ["the trash step fails", false, true, ["trash"]],
    ["both fail", true, true, ["expire", "trash"]],
  ])("says what failed, and still does the rest: %s", async (_name, database, bucket, logged) => {
    const i = await inProcess();
    i.fake.objects.set("bodies/due/1", new Uint8Array(1));
    i.fake.sqlite.prepare("INSERT INTO trash (body_key, size, due_at) VALUES (?, ?, ?)").run("bodies/due/1", 1, 0);
    i.fake.hooks.failBucketDelete = bucket;
    const env = database ? { ...i.env, DB: { ...i.fake.db, batch: async (all: (D1PreparedStatement & { sql: string })[]) => {
      if (all.some((s) => s.sql.startsWith("UPDATE shares"))) throw new Error("d1 down");
      return i.fake.db.batch(all);
    } } as unknown as D1Database } : i.env;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = worker.scheduled({} as ScheduledController, env);
    if (database || bucket) await expect(run).rejects.toThrow(database ? "d1 down" : "bucket unavailable");
    else await run;
    expect(errors.mock.calls.filter((c) => c[0] === "scheduled").map((c) => c[1])).toEqual(logged);
    expect(i.fake.objects.has("bodies/due/1")).toBe(bucket);
    errors.mockRestore();
  });
});

test("a view is counted while its Share lives, and never for one that was erased or ended before the count arrived", async () => {
  const { store, sqlite, rows } = storeEnv();
  const slugs = ["Live00000001", "Gone00000001", "Old000000001"];
  for (const slug of slugs) await store.createShare({ ...aPage(slug), title: "t" });
  await store.eraseShare(AUTHOR, "Gone00000001", Date.now());
  sqlite.exec("UPDATE shares SET expires_at = 1 WHERE slug = 'Old000000001'");
  for (const slug of slugs) await store.countView(slug, "2026-01-01");
  expect(rows("SELECT slug, views FROM share_views")).toEqual([{ slug: "Live00000001", views: 1 }]);
});
