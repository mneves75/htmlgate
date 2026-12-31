import { expect, test } from "vitest";
import { fakeEnv } from "./fake-env";
import { AUTHOR } from "./model-world";

// Until migration 0005 the table was named `drops`. An Instance that old may still be brought up to date.
test("every Share, Version, body, ledger row and token of an old Instance comes through the later migrations as it was", () => {
  const held: Record<string, Record<string, unknown>[]> = {};
  const env = fakeEnv({
    before: "0005_shares.sql",
    seed: (db) => {
      db.exec(`
        INSERT INTO tokens (id, author, name, digest, created_at, last_used_at, revoked_at) VALUES ('tok000000001', '${AUTHOR}', 'laptop', 'digest-value', 90, 150, NULL);
        INSERT INTO drops (slug, author, title, description, tags, public, latest_version, created_at, updated_at, changed_by, changed_at, deleted_at, expires_at, expiry_set) VALUES
          ('Upgrade00001', '${AUTHOR}', 'Expires', 'kept description', '{"project":"kept"}', 1, 2, 100, 200, 'tok', 200, NULL, 300, 1),
          ('Upgrade00002', '${AUTHOR}', 'Soft deleted', 'kept description', '{"project":"kept"}', 0, 2, 100, 200, 'tok', 200, 250, NULL, 0);
        INSERT INTO versions (slug, n, body_key, size, created_at, token_id, kind, files) VALUES
          ('Upgrade00001', 1, 'bodies/Upgrade00001/first', 42, 100, 'tok', 'page', NULL),
          ('Upgrade00001', 2, 'bodies/Upgrade00001/second', 84, 200, 'tok', 'site', '{"index.html":[0,42,42,0]}');
        INSERT INTO versions_d1_legacy (slug, n, body, size, created_at, token_id) VALUES ('Upgrade00001', 1, '<p>legacy</p>', 13, 100, 'tok');
        INSERT INTO trash (body_key, size, due_at) VALUES ('bodies/Upgrade00002/old', 55, 500)`);
      for (const table of ["drops", "versions", "versions_d1_legacy", "trash", "tokens"]) held[table] = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all();
    },
  });
  for (const [table, rows] of Object.entries(held)) {
    expect(rows.length, table).toBeGreaterThan(0);
    expect(env.rows(`SELECT * FROM ${table === "drops" ? "shares" : table} ORDER BY 1, 2`), table).toMatchObject(rows);
  }
  // What was added since leaves them as open, and as able, as they were.
  expect(env.rows("SELECT DISTINCT read_scope, recipient_emails FROM shares")).toEqual([{ read_scope: null, recipient_emails: "[]" }]);
  expect(env.rows("SELECT role, expires_at, share_slug, max_expiry_days, allow_public_write, public_key FROM tokens"))
    .toEqual([{ role: "full", expires_at: null, share_slug: null, max_expiry_days: null, allow_public_write: 1, public_key: null }]);
  expect([env.rows("PRAGMA integrity_check"), env.rows("PRAGMA foreign_key_check")]).toEqual([[{ integrity_check: "ok" }], []]);
});
