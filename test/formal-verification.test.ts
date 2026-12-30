// Store behaviour the models do not reach (two sweeps, same-millisecond ledger rows, the cron's D1 budget) and
// the write lifecycle in src/state-machines.ts. The models' own checks are test/model-*.test.ts.
import { expect, test } from "vitest";
import worker from "../src/index";
import { classifyRouteResponse, initialApiWriteState, transitionApiWrite } from "../src/state-machines";
import { Store } from "../src/store";
import { fakeEnv } from "./fake-env";
import { AUTHOR, BY, gate, storeEnv } from "./model-world";

// Every combination of a revoked sign-in, a missing Share and an outdated settings revision, on the real Store.
test("erase and settings outcomes: a stale sign-in is told before a conflict or a missing Share", async () => {
  const env = storeEnv();
  const SIGNED_IN = 1_000;
  const share = (slug: string) => env.store.createShare({ slug, author: AUTHOR, title: slug, description: null, tags: "{}", body: "x", kind: "page", files: null, size: 1, tokenId: BY, now: Date.now(), limit: 1 << 30, expiry: { at: null, set: false } });
  const revision = (slug: string) => env.rows<{ changed_at: number }>(`SELECT changed_at FROM shares WHERE slug = '${slug}'`)[0]?.changed_at ?? 0;
  const save = async (slug: string, expected: number) => (await env.store.updateSettingsAtomic(AUTHOR, slug, { visibility: "private" }, SIGNED_IN, Date.now(), expected)).status;
  await share("Settings0001");
  expect(await save("Settings0001", -1)).toBe("conflict");
  expect(await save("Missing00001", 0)).toBe("missing");
  expect(await save("Settings0001", revision("Settings0001"))).toBe("saved");
  expect(await env.store.eraseShare(AUTHOR, "Missing00001", SIGNED_IN)).toBe("not-found");

  env.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?)").run(SIGNED_IN);
  for (const [slug, expected] of [["Settings0001", -1], ["Settings0001", revision("Settings0001")], ["Missing00001", 0]] as const) expect(await save(slug, expected)).toBe("stale");
  for (const slug of ["Settings0001", "Missing00001"]) expect(await env.store.eraseShare(AUTHOR, slug, SIGNED_IN)).toBe("stale-sign-in");
});

test("ApiWriteLifecycle enforces post-write token recheck on every non-2xx/non-401 outcome and fail-closed 503/401", () => {
  expect(classifyRouteResponse({ ok: true, status: 201 })).toBe("ok_2xx");
  expect(classifyRouteResponse({ ok: false, status: 401 })).toBe("unauthorized_401");
  expect(classifyRouteResponse({ ok: false, status: 404 })).toBe("non_ok_response");

  // 429 rate_limited still enters post_write_token_recheck; revoked token gets 401, not 429
  let s = initialApiWriteState<string>();
  s = transitionApiWrite(s, { type: "begin_write" });
  s = transitionApiWrite(s, { type: "write_limit_checked", result: { kind: "rate_limited" } });
  expect(s.phase).toBe("post_write_token_recheck");
  const revoked429 = transitionApiWrite(s, { type: "token_rechecked", live: false });
  expect(revoked429.phase === "completed" && revoked429.decision).toEqual({ kind: "fail_401_revoked" });

  // db_error on recheck fails closed 503
  const busy429 = transitionApiWrite(s, { type: "token_rechecked", live: null });
  expect(busy429.phase === "completed" && busy429.decision).toEqual({ kind: "fail_503_recheck_busy" });

  // live token preserves 429
  const live429 = transitionApiWrite(s, { type: "token_rechecked", live: true });
  expect(live429.phase === "completed" && live429.decision).toEqual({ kind: "fail_429_rate_limited" });

  // route throw + revoked token -> 401 (never rethrows), emptyTrashScheduled = true
  let r = transitionApiWrite(transitionApiWrite(initialApiWriteState<string>(), { type: "begin_write" }), {
    type: "write_limit_checked",
    result: { kind: "allowed" },
  });
  const err = new Error("boom");
  r = transitionApiWrite(r, { type: "route_completed", result: { kind: "unexpected_error", error: err }, emptyTrashScheduled: true });
  expect(r.phase).toBe("post_write_token_recheck");
  expect(r.emptyTrashScheduled).toBe(true);
  const revokedThrow = transitionApiWrite(r, { type: "token_rechecked", live: false });
  expect(revokedThrow.phase === "completed" && revokedThrow.decision).toEqual({ kind: "fail_401_revoked" });
  const liveThrow = transitionApiWrite(r, { type: "token_rechecked", live: true });
  expect(liveThrow.phase === "completed" && liveThrow.decision).toEqual({ kind: "rethrow", error: err });

  // ok_2xx skips recheck
  let ok = transitionApiWrite(transitionApiWrite(initialApiWriteState<string>(), { type: "begin_write" }), {
    type: "write_limit_checked",
    result: { kind: "allowed" },
  });
  ok = transitionApiWrite(ok, { type: "route_completed", result: { kind: "ok_2xx", response: "ok" }, emptyTrashScheduled: true });
  expect(ok).toEqual({ phase: "completed", routeRan: true, emptyTrashScheduled: true, decision: { kind: "return_response", response: "ok" } });
});

// Race #5: a row made due again in the millisecond a run selected it must not be dropped with that run's selection,
// whether the row is still the selected one or another run dropped it first and this is a new one.
test.each(["while the run holds it", "after another run dropped it"])("dueNow in the same millisecond keeps the row: %s", async (when) => {
  const env = fakeEnv();
  const prepare = env.db.prepare.bind(env.db);
  const NOW = 1_800_000_000_000;
  const db = { ...env.db, prepare: (sql: string) => prepare(sql.replaceAll("CAST(unixepoch('subsec') * 1000 AS INTEGER)", String(NOW))) } as unknown as D1Database;
  const remove = env.bucket.delete.bind(env.bucket);
  const selected = gate();
  let calls = 0;
  const bucket = { ...env.bucket, delete: async (keys: string | string[]) => { const n = ++calls; await remove(keys); if (n === 1) await selected.pass(); } } as unknown as R2Bucket;
  const store = new Store(db, bucket);
  env.sqlite.prepare("INSERT INTO trash (body_key, size, due_at, nonce) VALUES ('bodies/S1/k1', 100, ?, 'n0')").run(NOW);
  const held = store.emptyTrash();
  await selected.arrived;
  if (when === "after another run dropped it") await store.emptyTrash();
  await env.bucket.put("bodies/S1/k1", "<p>late upload</p>");
  await (store as unknown as { dueNow(key: string, size: number): Promise<void> }).dueNow("bodies/S1/k1", 100);
  selected.open();
  await held;
  expect(env.objects.has("bodies/S1/k1")).toBe(true);
  expect(env.rows("SELECT body_key FROM trash")).toEqual([{ body_key: "bodies/S1/k1" }]);
});

test("expire removes view counts for the expired Shares only", async () => {
  const env = storeEnv();
  for (const slug of ["Expire000001", "Expire000002"]) {
    await env.store.createShare({ slug, author: AUTHOR, title: slug, description: null, tags: "{}", body: "x", kind: "page", files: null, size: 1, tokenId: BY, now: Date.now(), limit: 1 << 30, expiry: { at: null, set: false } });
    await env.store.countView(slug, "2026-11-21");
  }
  env.sqlite.exec("UPDATE shares SET expires_at = 1 WHERE slug = 'Expire000001'");
  expect(await env.store.expire(Date.now())).toBe(1);
  expect(env.rows("SELECT slug FROM share_views")).toEqual([{ slug: "Expire000002" }]);
});

test("a sweep that fails backs off and does not block a later one", async () => {
  const env = fakeEnv();
  const remove = env.bucket.delete.bind(env.bucket);
  const bucket = {
    ...env.bucket,
    delete: async (keys: string | string[]) => {
      if ([keys].flat().some((k) => k.startsWith("bodies/S1/"))) throw new Error("transient R2 failure");
      await remove(keys);
    },
  } as unknown as R2Bucket;
  await env.bucket.put("bodies/S1/k1", "v1");
  await env.bucket.put("bodies/S2/k2", "v2");
  const now = Date.now();
  env.sqlite.prepare("INSERT INTO erase_sweeps (slug, due_at) VALUES ('S1', ?), ('S2', ?)").run(now - 1000, now - 500);
  expect(await new Store(env.db, bucket).drainEraseSweeps()).toBe(1);
  expect([...env.objects.keys()]).toEqual(["bodies/S1/k1"]);
  const [left] = env.rows<{ slug: string; due_at: number }>("SELECT slug, due_at FROM erase_sweeps");
  expect(left!.slug).toBe("S1");
  expect(left!.due_at).toBeGreaterThan(now + 200_000);
});

test("one cron run stays under the Workers Free D1 call cap with 20 sweeps of 100 bodies and 250 trash rows", async () => {
  const env = fakeEnv();
  const now = Date.now();
  for (let i = 0; i < 20; i++) {
    const slug = `SWEEP${String(i).padStart(7, "0")}`;
    for (let b = 0; b < 100; b++) await env.bucket.put(`bodies/${slug}/k${b}`, "v");
    env.sqlite.prepare("INSERT INTO erase_sweeps (slug, due_at) VALUES (?, ?)").run(slug, now - 1000 + i);
  }
  for (let i = 0; i < 250; i++) {
    await env.bucket.put(`bodies/TRASH0000000/k${i}`, "v");
    env.sqlite.prepare("INSERT INTO trash (body_key, size, due_at, nonce) VALUES (?, 20480, ?, 'n1')").run(`bodies/TRASH0000000/k${i}`, now - 1000);
  }
  // Every statement run outside a batch is one D1 call, and each batch is one.
  let calls = 0;
  let inBatch = false;
  const count = () => void (inBatch || calls++);
  const prepare = env.db.prepare.bind(env.db);
  const batch = env.db.batch.bind(env.db);
  const wrap = (s: D1PreparedStatement): D1PreparedStatement => ({
    ...s,
    bind: (...args: unknown[]) => wrap(s.bind(...args)),
    first: (async () => (count(), s.first())) as D1PreparedStatement["first"],
    all: (async () => (count(), s.all())) as D1PreparedStatement["all"],
    run: (async () => (count(), s.run())) as D1PreparedStatement["run"],
  }) as D1PreparedStatement;
  const db = {
    ...env.db,
    prepare: (sql: string) => wrap(prepare(sql)),
    batch: async (statements: D1PreparedStatement[]) => {
      calls++;
      inBatch = true;
      try { return await batch(statements); } finally { inBatch = false; }
    },
  } as unknown as D1Database;
  await worker.scheduled({} as ScheduledController, { DB: db, BODIES: env.bucket } as never);
  expect(calls).toBeLessThanOrEqual(43);
  expect(env.rows("SELECT slug FROM erase_sweeps")).toHaveLength(10);
  expect(env.rows("SELECT body_key FROM trash")).toHaveLength(0);
});
