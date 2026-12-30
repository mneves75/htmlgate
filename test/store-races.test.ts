// Races the models do not reach: writes that overlap, a slow upload against the cap, ledger rows of one millisecond, two
// sweeps, and how many times one run of the cleanup calls D1. The models' own checks are test/model-*.test.ts.
import { afterAll, expect, test } from "vitest";
import worker from "../src/index";
import { Store, VERSION_FLOOR } from "../src/store";
import { fakeEnv } from "./fake-env";
import { aPage, AUTHOR, gate, storeEnv } from "./model-world";
import { startInstance, stopAccess } from "./reviewer-beta10-harness";

afterAll(stopAccess);

/** Lets the first caller wait at `held` until the test opens it, and every later one pass. */
function once(held: ReturnType<typeof gate>) {
  let waits = true;
  return async () => {
    if (!waits) return;
    waits = false;
    await held.pass();
  };
}

test.each(["PATCH", "PUT"])("a %s held half-way keeps what another write changed meanwhile", async (method) => {
  const { api, env, fake } = await startInstance();
  const { slug } = (await api("POST", "/api/shares", { html: "original", title: "original", description: "original", metadata: { old: "1" } })).json;
  const path = `/api/shares/${slug}`;
  const held = gate();
  const wait = once(held);
  const slow = (s: D1PreparedStatement): D1PreparedStatement =>
    ({ ...s, bind: (...values: unknown[]) => slow(s.bind(...values)), first: async () => (await wait(), s.first()) }) as D1PreparedStatement;
  if (method === "PATCH") env.DB = { ...fake.db, prepare: (sql: string) => sql.startsWith("UPDATE shares") ? slow(fake.db.prepare(sql)) : fake.db.prepare(sql) } as D1Database;
  else env.BODIES = { ...fake.bucket, put: async (key: string, value: string) => (await wait(), fake.bucket.put(key, value)) } as unknown as R2Bucket;

  const first = api(method, path, method === "PATCH" ? { title: "first" } : { html: "second body" });
  await held.arrived;
  expect((await api("PATCH", path, { ...(method === "PUT" ? { title: "concurrent" } : {}), description: null, metadata: { concurrent: "yes" } })).status).toBe(200);
  held.open();
  expect((await first).status).toBe(200);
  expect((await api("GET", path)).json).toMatchObject({
    title: method === "PATCH" ? "first" : "concurrent", description: null, metadata: { concurrent: "yes" }, latest_version: method === "PUT" ? 2 : 1,
  });
  expect((await api("PATCH", path, { description: "set", metadata: {} })).json).toMatchObject({ description: "set", metadata: {} });
});

test("a PUT that names the Version it replaces is refused when another one lands during its upload", async () => {
  const { api, env, fake } = await startInstance();
  const { slug } = (await api("POST", "/api/shares", { html: "original", title: "t" })).json;
  const path = `/api/shares/${slug}`;
  const held = gate();
  const wait = once(held);
  env.BODIES = { ...fake.bucket, put: async (key: string, value: string) => (await wait(), fake.bucket.put(key, value)) } as unknown as R2Bucket;
  const late = api("PUT", path, { html: "late" }, { "if-match": `"${slug}-v1"` });
  await held.arrived;
  expect((await api("PUT", path, { html: "first" })).status).toBe(200);
  held.open();
  expect(await late).toMatchObject({ status: 412, json: { error: { code: "precondition_failed", current_version: 2 } } });
  expect((await api("GET", path)).json.latest_version).toBe(2);
});

// While the upload runs its room is given to another Share, so its object is over the cap until the refused publish hands
// it to the cleanup.
test("a publish whose upload outlives its reservation is refused, and its body goes", async () => {
  const { store, sqlite, bucket, objects, rows } = storeEnv();
  const put = bucket.put.bind(bucket);
  const held = gate();
  const wait = once(held);
  bucket.put = (async (key: string, value: string) => (await wait(), put(key, value))) as unknown as R2Bucket["put"];
  const publish = (slug: string) => store.createShare({ ...aPage(slug, { limit: VERSION_FLOOR }), title: slug });
  const late = publish("Late00000001");
  await held.arrived;
  sqlite.exec("UPDATE trash SET due_at = 1");
  await store.emptyTrash();
  expect(await publish("Other0000001")).toMatchObject({ slug: "Other0000001" });
  held.open();
  expect(await late).toBe("gone");
  expect(objects.size).toBe(2);
  await store.emptyTrash();
  expect([...objects.keys()].map((key) => key.split("/")[1])).toEqual(["Other0000001"]);
  expect(rows("SELECT body_key FROM trash")).toEqual([]);
});

// Every combination of a revoked sign-in, a missing Share and an outdated settings revision, on the real Store.
test("erase and settings outcomes: a stale sign-in is told before a conflict or a missing Share", async () => {
  const env = storeEnv();
  const SIGNED_IN = 1_000;
  const revision = (slug: string) => env.rows<{ changed_at: number }>(`SELECT changed_at FROM shares WHERE slug = '${slug}'`)[0]?.changed_at ?? 0;
  const save = async (slug: string, expected: number) => (await env.store.saveSettings(AUTHOR, slug, { visibility: "private" }, SIGNED_IN, Date.now(), expected)).status;
  await env.store.createShare({ ...aPage("Settings0001"), title: "t" });
  expect(await save("Settings0001", -1)).toBe("conflict");
  expect(await save("Missing00001", 0)).toBe("missing");
  expect(await save("Settings0001", revision("Settings0001"))).toBe("saved");
  expect(await env.store.eraseShare(AUTHOR, "Missing00001", SIGNED_IN)).toBe("not-found");

  env.sqlite.prepare("INSERT INTO revocations (id, at) VALUES (1, ?)").run(SIGNED_IN);
  for (const [slug, expected] of [["Settings0001", -1], ["Settings0001", revision("Settings0001")], ["Missing00001", 0]] as const) expect(await save(slug, expected)).toBe("stale");
  for (const slug of ["Settings0001", "Missing00001"]) expect(await env.store.eraseShare(AUTHOR, slug, SIGNED_IN)).toBe("stale-sign-in");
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
    await env.store.createShare({ ...aPage(slug), title: slug });
    await env.store.countView(slug, "2026-11-21");
  }
  env.sqlite.exec("UPDATE shares SET expires_at = 1 WHERE slug = 'Expire000001'");
  expect(await env.store.expire(Date.now())).toEqual(["Expire000001"]);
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
