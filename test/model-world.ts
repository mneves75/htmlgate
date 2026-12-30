// What the Store's model tours share: a gate to pause the real code at an await, and a fresh Store over fake-env.
import { fakeEnv } from "./fake-env";
import { Store } from "../src/store";

export const AUTHOR = "author@example.com";
export const BY = "t1";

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
  env.sqlite.prepare("INSERT INTO tokens (id, author, name, digest, created_at) VALUES (?, ?, 'cli', 'd', 0)").run(BY, AUTHOR);
  return { ...env, store: new Store(env.db, env.bucket) };
}

/** A ledger time as a model sees it: no row, due now, or `later`. */
export const due = (row: unknown, later: string) => (row === undefined ? "none" : (row as { due_at: number }).due_at <= Date.now() ? "due" : later);
