// What the Store's tests share: a token and a page to publish, a gate to pause the real code at an await, and a fresh
// Store over fake-env with one clock.
import { vi } from "vitest";
import { fakeEnv } from "./fake-env";
import { Store, type EffectiveToken, type Publish } from "../src/store";

export const AUTHOR = "author@example.com";
export const BY = "t1";

/** A token without limits, as the API hands it to the Store. */
export const full = (id = BY): EffectiveToken => ({ id, role: "full", expiresAt: null, shareSlug: null, maxExpiryDays: null, allowPublicWrite: true, ownerTokenOnly: false });

/** What the Store takes to publish a small page. A new Share needs a title too. */
export function aPage(slug: string, over: Partial<Publish> & { body?: string } = {}): Publish {
  const body = over.body ?? "<p>";
  return { slug, author: AUTHOR, kind: "page", files: null, body, size: body.length, by: full(), now: Date.now(), limit: 1 << 30, expiry: { at: null, set: false }, ...over };
}

/** A point the code waits at until the schedule releases it. */
export function gate() {
  let open!: () => void;
  let fail!: (e: Error) => void;
  let arrive!: () => void;
  const arrived = new Promise<void>((r) => (arrive = r));
  const released = new Promise<void>((r, j) => ((open = r), (fail = j)));
  released.catch(() => {});
  return { arrived, open, fail, pass: () => (arrive(), released) };
}

export function storeEnv() {
  const env = fakeEnv();
  // A graph tour runs the same statements thousands of times, so each is compiled once.
  const compile = env.sqlite.prepare.bind(env.sqlite);
  const compiled = new Map<string, ReturnType<typeof compile>>();
  env.sqlite.prepare = (sql: string) => compiled.get(sql) ?? compiled.set(sql, compile(sql)).get(sql)!;
  // Date.now() and SQLite read this clock, which only a tour moves: a ledger time reads the same on every host.
  // (With two clocks, one a millisecond ahead makes a row that is due read as reserved.) Set it up before any
  // statement that reads the time is compiled.
  let now = Date.now();
  env.sqlite.function("unixepoch", { deterministic: false, varargs: true }, () => (now + 0.5) / 1000);
  env.sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at) VALUES (?, ?, 'cli', 'd', 0)").run(BY, AUTHOR);
  const advance = (ms: number) => void (now += ms);
  /** Puts Date.now() on this clock and moves it on before every operation. */
  const tick = (act: Record<string, () => unknown>) => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (const [name, run] of Object.entries(act)) act[name] = () => (advance(1), run());
  };
  return { ...env, store: new Store(env.db, env.bucket), advance, tick };
}

/** A ledger time as a model sees it: no row, due now, or `later`. */
export const due = (row: unknown, later: string) => (row === undefined ? "none" : (row as { due_at: number }).due_at <= Date.now() ? "due" : later);
