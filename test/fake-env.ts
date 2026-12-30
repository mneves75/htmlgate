// A D1 and an R2 bucket for Store tests that need no Worker: real SQLite (node:sqlite) with every migration,
// and an in-memory bucket. A batch is one transaction and batches run one at a time, as on D1; `between` runs after each
// statement of a batch, so a test can change the database's state mid-transaction (a clock passing an expiry, say).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

interface FakeStatement {
  sql: string;
  values: SQLInputValue[];
  bind: (...values: SQLInputValue[]) => FakeStatement;
  run: () => Promise<{ results: unknown[]; meta: { changes: number } }>;
  all: <T = unknown>() => Promise<{ results: T[] }>;
  first: <T = unknown>() => Promise<T | null>;
}

/** `seed`, when given, runs just before the migration named `before`, as data an older Instance already holds. */
export function fakeEnv(opts: { before?: string; through?: string; seed?: (sqlite: DatabaseSync) => void } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    // `through` pins a review to one migration: later ones add their own objects and must not enter its comparison.
    if (opts.through && f > opts.through) continue;
    if (f === opts.before) opts.seed?.(sqlite);
    sqlite.exec(readFileSync(join(dir, f), "utf8"));
  }

  const hooks: { between?: (index: number, sql: string) => void; failBucketDelete?: boolean; failFirst?: (sql: string) => boolean } = {};
  const prepare = (sql: string, values: SQLInputValue[] = []): FakeStatement => ({
    sql, values,
    bind: (...bound) => {
      // D1 refuses this; SQLite and the D1 of `wrangler dev` do not.
      if (bound.length > 100) throw new Error(`D1 binds 100 values in a statement, not ${bound.length}: ${sql}`);
      return prepare(sql, bound);
    },
    // As on D1, a statement that returns rows carries them in `results`, inside a batch too.
    run: async () => {
      const st = sqlite.prepare(sql);
      if (st.columns().length) return { results: st.all(...values), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(st.run(...values).changes) } };
    },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    first: async <T>() => {
      if (hooks.failFirst?.(sql)) throw new Error("D1 unavailable");
      return (sqlite.prepare(sql).get(...values) as T | undefined) ?? null;
    },
  });
  const transaction = async (statements: FakeStatement[]) => {
    sqlite.exec("BEGIN");
    const results = [];
    try {
      for (const [i, s] of statements.entries()) {
        results.push(await s.run());
        hooks.between?.(i, s.sql);
      }
      sqlite.exec("COMMIT");
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
    return results;
  };
  let last: Promise<unknown> = Promise.resolve();
  const db = { prepare, batch: (statements: FakeStatement[]) => (last = last.catch(() => {}).then(() => transaction(statements))) };

  const objects = new Map<string, Uint8Array>();
  const bucket = {
    put: async (key: string, value: BodyInit) => void objects.set(key, new Uint8Array(await new Response(value).arrayBuffer())),
    get: async (key: string, opts?: { range?: { offset: number; length: number } }) => {
      const all = objects.get(key);
      if (!all) return null;
      const bytes = opts?.range ? all.slice(opts.range.offset, opts.range.offset + opts.range.length) : all;
      return { body: new Blob([bytes]).stream(), text: async () => new TextDecoder().decode(bytes), arrayBuffer: async () => bytes.slice().buffer };
    },
    list: async (opts: { prefix?: string; cursor?: string } = {}) => ({
      objects: [...objects.entries()].filter(([k]) => k.startsWith(opts.prefix ?? "")).sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => ({ key, size: v.length })),
      truncated: false,
    }),
    delete: async (keys: string | string[]) => {
      if (hooks.failBucketDelete) throw new Error("bucket unavailable");
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };

  const one = <T>(sql: string, ...values: SQLInputValue[]) => sqlite.prepare(sql).get(...values) as T;
  const rows = <T>(sql: string, ...values: SQLInputValue[]) => sqlite.prepare(sql).all(...values) as T[];
  return { db: db as unknown as D1Database, bucket: bucket as unknown as R2Bucket, sqlite, objects, hooks, one, rows };
}

/** A Workers rate limit within one window: the first `limit` calls for each key succeed. `keys` counts the calls. */
export function windowLimit(limit: number) {
  const keys = new Map<string, number>();
  return {
    keys,
    limit: async ({ key }: { key: string }) => {
      const n = (keys.get(key) ?? 0) + 1;
      keys.set(key, n);
      return { success: n <= limit };
    },
  };
}
