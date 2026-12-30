// Store-level behavior of expiry (plan 008), on real SQLite with every migration. No Worker.
import { describe, expect, test } from "vitest";
import { foldEmail } from "../src/email";
import { Store, type Expiry } from "../src/store";
import { fakeEnv } from "./fake-env";
import { aPage, BY, full } from "./model-world";

const AUTHOR = foldEmail("author@example.com");
const DAY = 24 * 60 * 60 * 1000;
let counter = 0;
const slug = () => `S${String(++counter).padStart(11, "0")}`;

/** Every write names the token that made it, and the Store refuses a token that is not live. */
const withToken = (env: ReturnType<typeof fakeEnv>) => {
  env.sqlite.exec(`INSERT INTO tokens (id, author, name, digest, created_at) VALUES ('${BY}', '${AUTHOR}', 't', 'd', 0)`);
  return { ...env, store: new Store(env.db, env.bucket) };
};

function setup() {
  return withToken(fakeEnv());
}

const version = (s: string, now: number, expiry: Expiry = { at: now + 30 * DAY, set: false }) => aPage(s, { now, expiry });
const page = (...args: Parameters<typeof version>) => ({ ...version(...args), title: "t" });
const everyShare = { page: 1, pageSize: 50, q: "", visibility: "all", tags: [], sortBy: "updated_at", sortDir: "desc", sinceDay: "2026-01-01" } as const;

describe("expiry", () => {
  test("a default date moves with each publish; a date a Publisher set stays", async () => {
    const { store, one } = setup();
    const a = slug();
    const t0 = Date.now();
    expect(await store.createShare(page(a, t0))).toMatchObject({ slug: a, latest_version: 1 });
    expect(one<{ expires_at: number; expiry_set: number }>("SELECT expires_at, expiry_set FROM shares WHERE slug = ?", a)).toEqual({ expires_at: t0 + 30 * DAY, expiry_set: 0 });

    expect(await store.addVersion(version(a, t0 + 1000))).toMatchObject({ slug: a, latest_version: 2 });
    expect(one<{ expires_at: number }>("SELECT expires_at FROM shares WHERE slug = ?", a).expires_at).toBe(t0 + 1000 + 30 * DAY);

    await store.updateFields(AUTHOR, a, { expiry: { at: t0 + 7 * DAY, set: true } }, full(), t0 + 2000);
    expect(await store.addVersion(version(a, t0 + 3000))).toMatchObject({ latest_version: 3 });
    expect(one<{ expires_at: number; expiry_set: number }>("SELECT expires_at, expiry_set FROM shares WHERE slug = ?", a)).toEqual({ expires_at: t0 + 7 * DAY, expiry_set: 1 });

    expect(await store.addVersion(version(a, t0 + 4000, { at: null, set: true }))).toMatchObject({ latest_version: 4, expires_at: null });
    expect(one<{ expires_at: number | null }>("SELECT expires_at FROM shares WHERE slug = ?", a).expires_at).toBeNull();
  });

  test("a Share published before expiry existed keeps never through its next publish", async () => {
    const now = Date.now();
    const env = fakeEnv({
      before: "0004_expiry_and_sites.sql",
      seed: (db) => {
        db.prepare(`INSERT INTO drops (slug, author, title, tags, public, latest_version, created_at, updated_at, changed_by, changed_at)
          VALUES ('OldShare0001', ?, 'old', '{}', 0, 1, ?, ?, 'tok', ?)`).run(AUTHOR, now, now, now);
        db.prepare("INSERT INTO versions (slug, n, body_key, size, created_at, token_id) VALUES ('OldShare0001', 1, 'bodies/OldShare0001/a', 1, ?, 'tok')").run(now);
      },
    });
    const { store } = withToken(env);
    expect(await store.addVersion(version("OldShare0001", now + 1))).toMatchObject({ latest_version: 2 });
    expect(env.one<{ expires_at: number | null; expiry_set: number }>("SELECT expires_at, expiry_set FROM shares WHERE slug = 'OldShare0001'"))
      .toEqual({ expires_at: null, expiry_set: 1 });
  });

  test("an Instance whose default is never leaves a default Share without a date", async () => {
    const { store } = setup();
    const a = slug();
    expect(await store.createShare(page(a, Date.now(), { at: null, set: false }))).toMatchObject({ slug: a, expires_at: null });
  });

  test("an expired Share is missing to every read and refuses every change", async () => {
    const { store, sqlite } = setup();
    const a = slug();
    const now = Date.now();
    await store.createShare(page(a, now));
    sqlite.prepare("UPDATE shares SET expires_at = ? WHERE slug = ?").run(now - 1, a);
    expect(await store.share(AUTHOR, a, full())).toBeNull();
    expect((await store.useTokenWithShares({ digest: "d" }, AUTHOR, { tags: [], sort: "updated_at", page: 1, pageSize: 50 }, now)).total).toBe(0);
    expect(await store.uiSharesPage(AUTHOR, { ...everyShare, tags: [] })).toEqual({ total: 0, publicTotal: 0, filteredTotal: 0, shares: [], allTags: [] });
    expect(await store.viewableVersion(AUTHOR, a, null, { email: AUTHOR, member: true })).toBeNull();
    expect(await store.useTokenWithVersions({ digest: "d" }, AUTHOR, a, now)).toMatchObject({ token: { id: BY }, versions: [] });
    expect(await store.version(AUTHOR, a, 1, full())).toBeNull();
    expect(await store.addVersion(version(a, now))).toBe("gone");
    expect(await store.updateFields(AUTHOR, a, { title: "changed", expiry: { at: null, set: false } }, full(), now)).toBeNull();
    expect(await store.setPublic(AUTHOR, a, true, full(), now)).toBeNull();
    expect(await store.updateSettings(AUTHOR, a, { visibility: "public" }, full(), now)).toBeNull();
    expect(await store.deleteShare(AUTHOR, a, full(), now)).toBe(false);
    expect(sqlite.prepare("SELECT title, public, latest_version, deleted_at FROM shares WHERE slug = ?").get(a)).toEqual({ title: "t", public: 0, latest_version: 1, deleted_at: null });
  });

  test("an expiry passing between the statements of a publish cannot split it", async () => {
    const { store, sqlite, hooks, one } = setup();
    const a = slug();
    const now = Date.now();
    await store.createShare(page(a, now));
    // The Version INSERT was admitted while the Share was live; then the clock passes its expiry.
    hooks.between = (i, sql) => {
      if (i === 0 && sql.startsWith("INSERT INTO versions")) sqlite.prepare("UPDATE shares SET expires_at = 1 WHERE slug = ?").run(a);
    };
    expect(await store.addVersion(version(a, now + 1, { at: now + 1000, set: true }))).toMatchObject({ latest_version: 2 });
    hooks.between = undefined;
    const d = one<{ latest_version: number }>("SELECT latest_version FROM shares WHERE slug = ?", a);
    const v = one<{ n: number }>("SELECT MAX(n) AS n FROM versions WHERE slug = ?", a);
    expect(d.latest_version).toBe(v.n);
  });

  test("cleanup purges expired Shares 50 at a time until none is left, and only those", async () => {
    const { store, sqlite, objects, one } = setup();
    // Everything happened in the past, so the bodies cleanup queues are due at once.
    const now = Date.now() - 60_000;
    const expired: string[] = [];
    for (let i = 0; i < 53; i++) {
      const s = slug();
      expired.push(s);
      await store.createShare(page(s, now));
      await store.addVersion(version(s, now + 1));
    }
    const [deletedFirst, other] = expired as [string, string];
    await store.deleteShare(AUTHOR, deletedFirst, full(), now + 2);
    // Tied dates: every expired Share expires at the same moment.
    sqlite.prepare(`UPDATE shares SET expires_at = ? WHERE slug IN (${expired.map(() => "?").join(",")})`).run(now + 10, ...expired);
    const live = slug();
    await store.createShare(page(live, now));
    const liveBody = one<{ body_key: string }>("SELECT body_key FROM versions WHERE slug = ?", live).body_key;
    // Every Share carries counts; the purge must take the expired ones' and leave the live Share's.
    for (const s of [...expired, live]) {
      sqlite.prepare("INSERT INTO share_views (slug, day, views) VALUES (?, '2026-01-01', 3)").run(s);
    }
    const expiredBodies = 53 * 2;
    expect(objects.size).toBe(expiredBodies + 1);

    const rounds = [await store.expire(now + 20), await store.expire(now + 20), await store.expire(now + 20)];
    expect(rounds.map((slugs) => slugs.length)).toEqual([50, 3, 0]);
    expect(rounds.flat().sort()).toEqual(expired.sort());
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM trash WHERE due_at > ?", Date.now()).n).toBe(0);

    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM versions WHERE slug != ?", live).n).toBe(0);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM trash").n).toBe(expiredBodies);
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM shares WHERE deleted_at IS NULL AND slug != ?", live).n).toBe(0);
    expect(one<{ deleted_at: number }>("SELECT deleted_at FROM shares WHERE slug = ?", deletedFirst).deleted_at).toBe(now + 2);
    expect(one<{ deleted_at: number }>("SELECT deleted_at FROM shares WHERE slug = ?", other).deleted_at).toBe(now + 10);

    for (let i = 0; i < 3; i++) await store.emptyTrash();
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM trash").n).toBe(0);
    expect([...objects.keys()]).toEqual([liveBody]);
    expect(await store.share(AUTHOR, live, full())).not.toBeNull();
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM share_views WHERE slug != ?", live).n).toBe(0);
    expect(one<{ n: number }>("SELECT views AS n FROM share_views WHERE slug = ?", live).n).toBe(3);
  });

  test("a count lands while the Share is live, and never for one that is gone or expired", async () => {
    const { store, sqlite, one } = setup();
    const now = Date.now();
    const live = slug();
    await store.createShare(page(live, now));
    await store.countView(live, "2026-01-01");
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM share_views WHERE slug = ?", live).n).toBe(1);
    // A view racing an erasure: the page was read, the Author erased the Share, then the count arrives.
    await store.eraseShare(AUTHOR, live, now);
    await store.countView(live, "2026-01-01");
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM share_views WHERE slug = ?", live).n).toBe(0);
    // And a Share whose date has passed counts nothing, so no row outlives the cleanup that will never see it.
    const old = slug();
    await store.createShare(page(old, now));
    sqlite.prepare("UPDATE shares SET expires_at = ? WHERE slug = ?").run(now - 1000, old);
    await store.countView(old, "2026-01-01");
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM share_views WHERE slug = ?", old).n).toBe(0);
  });

  test("a Share left with no Version is purged when its date passes, and is never live again", async () => {
    const { store, one, sqlite } = setup();
    const past = Date.now() - 10_000;
    sqlite.prepare(`INSERT INTO shares (slug, author, title, description, tags, public, latest_version, created_at, updated_at, changed_by, changed_at, expires_at, expiry_set)
      VALUES ('Legacy000001', ?, 'legacy', 'desc', '{"a":"1"}', 0, 1, ?, ?, '${BY}', ?, ?, 1)`).run(AUTHOR, past, past, past, past);
    expect(await store.expire(Date.now())).toEqual(["Legacy000001"]);
    expect(one("SELECT deleted_at, expires_at, title, description, tags FROM shares")).toEqual({ deleted_at: past, expires_at: null, title: "", description: null, tags: "{}" });
    expect((await store.uiSharesPage(AUTHOR, { ...everyShare, tags: [] })).total).toBe(0);
  });

  test("a failed bucket delete keeps the ledger rows for a later try", async () => {
    const { store, sqlite, hooks, one } = setup();
    const a = slug();
    const now = Date.now() - 60_000;
    await store.createShare(page(a, now));
    sqlite.prepare("UPDATE shares SET expires_at = ? WHERE slug = ?").run(now, a);
    await store.expire(now + 1);
    hooks.failBucketDelete = true;
    await expect(store.emptyTrash()).rejects.toThrow();
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM trash").n).toBe(1);
    hooks.failBucketDelete = false;
    await store.emptyTrash();
    expect(one<{ n: number }>("SELECT COUNT(*) AS n FROM trash").n).toBe(0);
  });
});
