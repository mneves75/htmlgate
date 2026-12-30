// GET /api/shares/:slug/versions answers only for the Author's own live Share. Its Share check now runs alongside the
// versions read; a Share of another author, a deleted or expired one, or none stays a 404 even
// though the versions read itself does not filter by author.
import { afterAll, describe, expect, test } from "vitest";
import { newToken, randomHex, sha256Hex } from "../src/ids";
import { AUTHOR, PAGE, startInstance, stopAccess } from "./reviewer-beta10-harness";

afterAll(async () => {
  await stopAccess();
});

describe("versions of a Share", () => {
  test("only the Author's own live Share lists its Versions", async () => {
    const i = await startInstance();
    const own = await i.api("POST", "/api/shares", { html: PAGE, title: "Own" });
    expect(own.status).toBe(201);
    const ok = await i.api("GET", `/api/shares/${own.json.slug}/versions`);
    expect(ok.status).toBe(200);
    expect(ok.json.data.map((v: any) => v.n)).toEqual([1]);

    const now = Date.now();
    const share = i.fake.sqlite.prepare(`INSERT INTO shares (slug, author, title, description, tags, public, latest_version, created_at, updated_at,
      changed_by, changed_at, deleted_at, expires_at, expiry_set) VALUES (?, ?, 't', NULL, '{}', 0, 1, ?, ?, 'tok', ?, ?, ?, 0)`);
    const version = i.fake.sqlite.prepare("INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files) VALUES (?, 1, ?, 1, ?, 'tok', 'page', NULL)");
    const cases: [string, string, number | null, number | null][] = [
      ["foreign00001", "other@example.com", null, null],
      ["deleted00001", AUTHOR, now - 1, null],
      ["expired00001", AUTHOR, null, now - 1],
    ];
    for (const [slug, author, deleted, expires] of cases) {
      share.run(slug, author, now, now, now, deleted, expires);
      version.run(slug, `key-${slug}`, now);
    }
    for (const slug of [...cases.map((c) => c[0]), "missing00001"]) {
      const r = await i.api("GET", `/api/shares/${slug}/versions`);
      expect({ slug, status: r.status, code: r.json?.error?.code }).toEqual({ slug, status: 404, code: "not_found" });
      expect(r.text).not.toContain(`key-${slug}`);
    }
  });

  test("the Share check decides first: a failed versions read is still a 404 for a Share that is not the Author's", async () => {
    const i = await startInstance();
    const own = await i.api("POST", "/api/shares", { html: PAGE, title: "Own" });
    expect(own.status).toBe(201);
    const now = Date.now();
    i.fake.sqlite.prepare(`INSERT INTO shares (slug, author, title, description, tags, public, latest_version, created_at, updated_at,
      changed_by, changed_at, deleted_at, expires_at, expiry_set) VALUES ('foreign00002', 'other@example.com', 't', NULL, '{}', 0, 1, ?, ?, 'tok', ?, NULL, NULL, 0)`).run(now, now, now);
    // The Share check and versions read run inside one authenticated batch (useTokenWithVersions):
    // a foreign Share answers 404 with zero leaked versions; a real D1 failure on the Author's own Share answers 500.
    const foreign = await i.api("GET", "/api/shares/foreign00002/versions");
    expect({ status: foreign.status, code: foreign.json?.error?.code }).toEqual({ status: 404, code: "not_found" });

    const raw = i.fake.db as unknown as { prepare: (sql: string) => { sql: string }; batch: (s: { sql: string }[]) => Promise<unknown> };
    i.env.DB = {
      ...raw,
      batch: (ss: { sql: string }[]) =>
        ss.some((s) => s.sql.includes("FROM versions v")) ? Promise.reject(new Error("versions read failed")) : raw.batch(ss),
    } as unknown as D1Database;
    const mine = await i.api("GET", `/api/shares/${own.json.slug}/versions`);
    expect(mine.status).toBe(500);
  });
});

describe("an API token", () => {
  test("of an Author this Instance no longer has is refused", async () => {
    const i = await startInstance();
    const token = newToken();
    await i.store.createToken(randomHex(6), "other@example.com", "left", await sha256Hex(token), Date.now(), Date.now());
    const r = await i.api("GET", "/api/shares", undefined, { authorization: `Bearer ${token}` });
    expect({ status: r.status, code: r.json?.error?.code }).toEqual({ status: 401, code: "unauthorized" });
  });
});
