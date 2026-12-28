import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  ALL_BUG_REPLAYS,
  ALL_MODELS,
  checkTlaModel,
  detectCodeDeviationsFromSource,
  runFormalVerification,
} from "../formal/verify";
import { fakeEnv } from "./fake-env";
import worker from "../src/index";
import { Store } from "../src/store";
import {
  abortZipBatch,
  classifyRouteResponse,
  createZipInflateBatch,
  decideEraseShareOutcome,
  decideShareSettingsOutcome,
  initialApiWriteState,
  initialShareSettingsState,
  isZipBatchAborted,
  registerZipReader,
  releaseZipReader,
  resolveExpectedSettingsRevision,
  transitionApiWrite,
  transitionEraseSweep,
  transitionEraseWorkflow,
  transitionShareSettings,
  verifyCasUploadBlob,
} from "../src/state-machines";
import { readVerifiedCasBlob } from "../packages/cli/src/files";

describe("formal state-machine verification via everystate TLA+", () => {
  test("baseline conformance checks and all registered models pass", () => {
    const out = runFormalVerification(process.cwd(), { replayBugs: false });
    expect(out.deviations).toEqual([]);
    expect(out.ok).toBe(true);
    expect(out.results.map((result) => result.model)).toEqual(ALL_MODELS);
    expect(out.results.find((result) => result.model === "AudienceLifecycle")?.statesExplored ?? 0).toBeGreaterThan(0);
    expect(ALL_BUG_REPLAYS.filter((replay) => replay.model === "AudienceLifecycle")
      .map((replay) => replay.expectedInvariant)).toEqual([
      "TicketUsesCurrentAudience",
      "TicketUsesClaimedVersion",
      "SettingsCommitRequiresLiveToken",
      "LegacyUnpublishPreservesNarrowAudience",
    ]);
    expect(out.results.every((r) => r.ok)).toBe(true);
    expect(out.results[0]!.statesExplored).toBeGreaterThan(50_000);
    expect(out.results[1]!.statesExplored).toBeGreaterThan(50);
    expect(out.results[5]!.statesExplored).toBeGreaterThan(20);
    expect(out.results[6]!.statesExplored).toBeGreaterThan(10_000);
    expect(out.results[7]!.statesExplored).toBeGreaterThan(20);
    expect(out.results.find((result) => result.model === "ShareSettingsConcurrency")?.statesExplored ?? 0).toBeGreaterThan(1_000);
    expect(ALL_BUG_REPLAYS.filter((replay) => replay.model === "ShareSettingsConcurrency")
      .map((replay) => replay.expectedInvariant)).toEqual([
      "NoStaleSignInCommit",
      "NoLostUpdateOnAccess",
      "AccessRequiresExpectedRevision",
      "StaleTakesPrecedenceOverConflictAndMissing",
      "RevisionStrictlyMonotonicOnCommit",
      "TagsOnlyPreservesAccessMode",
    ]);
  });

  test.each(ALL_BUG_REPLAYS)(
    "TLA+ $model replays bug $bug ($source) and catches $expectedInvariant",
    ({ model, bug, expectedInvariant }) => {
      const res = checkTlaModel(model, bug);
      expect(res.ok).toBe(false);
      expect(res.violation?.invariant).toBe(expectedInvariant);
      expect(res.violation?.trace.length).toBeGreaterThan(0);
    },
  );

  test("real SQLite confirms Store.expire() purges share_views for the expired batch without losing the next batch's views", async () => {
    const env = fakeEnv();
    const store = new Store(env.db, env.bucket);
    const now = Date.now();
    await store.createToken("tok123456789", "a@b.c", "ci", "d", now, now);
    for (const slug of ["Expire000001", "Expire000002"]) {
      expect(await store.createShare({
        slug, author: "a@b.c", title: slug, description: null, tags: "{}",
        body: "<p>x</p>", kind: "page", files: null, size: 8, tokenId: "tok123456789",
        now, limit: 10_000_000, expiry: { at: now + 60_000, set: true },
      })).toBe("written");
      await store.countView(slug, "2026-11-21");
    }
    env.sqlite.prepare("UPDATE shares SET expires_at = ? WHERE slug = 'Expire000001'").run(now - 10);
    expect(await store.expire(now)).toBe(1);
    expect(env.rows("SELECT slug FROM share_views ORDER BY slug")).toEqual([{ slug: "Expire000002" }]);
  });

  test("real SQLite: two concurrent emptyTrash() workers racing dueNow() in the same millisecond keep the re-ledgered row for retry", async () => {
    const env = fakeEnv();
    const origPrepare = env.db.prepare.bind(env.db);
    const FIXED_NOW = 1_800_000_000_000;
    const pinnedDb = {
      ...env.db,
      prepare: (sql: string) => origPrepare(sql.replaceAll("CAST(unixepoch('subsec') * 1000 AS INTEGER)", String(FIXED_NOW))),
    } as unknown as D1Database;

    const origDelete = env.bucket.delete.bind(env.bucket);
    let deleteCount = 0;
    let releaseWorker2!: () => void;
    const worker2Gate = new Promise<void>((r) => { releaseWorker2 = r; });
    const racingBucket = {
      ...env.bucket,
      delete: async (keys: string | string[]) => {
        const n = ++deleteCount;
        await origDelete(keys);
        if (n === 2) await worker2Gate;
      },
    } as unknown as R2Bucket;

    const store = new Store(pinnedDb, racingBucket);
    env.sqlite.prepare("INSERT INTO trash (body_key, size, due_at, nonce) VALUES (?, ?, ?, ?)").run("bodies/S1/k1", 100, FIXED_NOW, "n0");

    const w1 = store.emptyTrash();
    const w2 = store.emptyTrash();
    await w1;
    await env.bucket.put("bodies/S1/k1", "<p>late upload</p>");
    await (store as unknown as { dueNow: (key: string, size: number) => Promise<void> }).dueNow("bodies/S1/k1", 100);
    releaseWorker2();
    await w2;

    expect(env.objects.has("bodies/S1/k1")).toBe(true);
    expect(env.rows("SELECT body_key FROM trash WHERE body_key = 'bodies/S1/k1'")).toEqual([{ body_key: "bodies/S1/k1" }]);
  });

  test("code-to-model conformance rejects src/store.ts when dueNow() drops the fresh nonce update", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const brokenStore = storeSrc.replace("nonce = excluded.nonce", "due_at = excluded.due_at");
    expect(brokenStore).not.toBe(storeSrc);
    const findings = detectCodeDeviationsFromSource(brokenStore, tokenSrc);
    expect(findings.map((f) => f.detectedVariant)).toContain("due-now-two-empty-trash-race");
  });

  test("code-to-model conformance rejects src/store.ts when a token-authorized write skips the live-token re-check", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc)).toEqual([]);
    const brokenStore = storeSrc.replace(/(async setPublic[\s\S]*?) AND \$\{LIVE_TOKEN\}/, "$1");
    expect(brokenStore).not.toBe(storeSrc);
    const findings = detectCodeDeviationsFromSource(brokenStore, tokenSrc);
    expect(findings).toEqual([expect.objectContaining({ symbol: "Store.setPublic", detectedVariant: "write-skips-token" })]);
  });

  test.each([
    ["the unguarded INSERT of 0.1.24", (s: string) => s.replace(/SELECT ([?, ]+) WHERE \$\{NOT_REVOKED_SINCE\}/, "VALUES ($1)")],
    ["a guard that no longer reads the revocation record", (s: string) => s.replace("FROM revocations WHERE at >= ?", "FROM tokens WHERE created_at >= ?")],
    ["the request's clock bound in place of the sign-in time", (s: string) => s.replace(/(createToken[\s\S]*?\.bind\([^)]*?),\s*signedInAt\)/, "$1, now)")],
  ])("code-to-model conformance rejects Store.createToken with %s", (_name, mutate) => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const brokenStore = mutate(storeSrc);
    expect(brokenStore).not.toBe(storeSrc);
    expect(detectCodeDeviationsFromSource(brokenStore, tokenSrc))
      .toEqual([expect.objectContaining({ symbol: "Store.createToken", detectedVariant: "mint-skips-marker" })]);
  });

  test("code-to-model conformance rejects Store.eraseShare when it skips NOT_REVOKED_SINCE", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const brokenStore = storeSrc.replace("DELETE FROM shares WHERE slug = ? AND author = ? AND ${NOT_REVOKED_SINCE}", "DELETE FROM shares WHERE slug = ? AND author = ?");
    expect(brokenStore).not.toBe(storeSrc);
    expect(detectCodeDeviationsFromSource(brokenStore, tokenSrc))
      .toEqual([expect.objectContaining({ symbol: "Store.eraseShare", detectedVariant: "erase-skips-marker" })]);
  });

  test.each([
    ["records the revocation time after the token UPDATE", (s: string) => s.replace(/(\n {4}`INSERT INTO revocations[^\n]*)(\n {4}`UPDATE tokens[^\n]*)/, "$2$1")],
    ["never sends the revocation time to D1", (s: string) => s.replace("d1(marker, inst, flags, targetConfig);\n", "")],
    ["sends the token UPDATE to D1 before the revocation time", (s: string) => s
      .replace("          d1(marker, inst, flags, targetConfig);\n", "")
      .replace(".meta?.changes;\n", ".meta?.changes;\n          d1(marker, inst, flags, targetConfig);\n")],
    ["records the revocation time in seconds", (s: string) => s.replace("unixepoch('subsec') * 1000 AS INTEGER", "unixepoch('subsec') AS INTEGER")],
  ])("code-to-model conformance rejects revoke-all when it %s", (_name, mutate) => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const brokenToken = mutate(tokenSrc);
    expect(brokenToken).not.toBe(tokenSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, brokenToken))
      .toEqual([expect.objectContaining({ symbol: "revokeTokenStatements", detectedVariant: "marker-after-tokens" })]);
  });

  test("code-to-model conformance rejects src/api.ts regressions on ApiWriteLifecycle", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const apiSrc = readFileSync(join(process.cwd(), "src/api.ts"), "utf8");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { api: apiSrc })).toEqual([]);

    const skipRecheck = apiSrc.replace('if (state.phase === "post_write_token_recheck")', 'if (state.phase === "post_write_token_recheck" && false)');
    expect(skipRecheck).not.toBe(apiSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { api: skipRecheck }))
      .toEqual([expect.objectContaining({ model: "ApiWriteLifecycle", detectedVariant: "skip-recheck-on-429" })]);

    const ignoreLiveness = apiSrc.replace('{ type: "token_rechecked", live }', '{ type: "token_rechecked", live: true }');
    expect(ignoreLiveness).not.toBe(apiSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { api: ignoreLiveness }))
      .toEqual([expect.objectContaining({ model: "ApiWriteLifecycle", detectedVariant: "fail-open-on-recheck-error" })]);

    const noFinallyTrash = apiSrc.replace("ctx.waitUntil(store.emptyTrash().catch((e) => console.error(\"trash\", e)));", "void 0;");
    expect(noFinallyTrash).not.toBe(apiSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { api: noFinallyTrash }))
      .toEqual([expect.objectContaining({ model: "ApiWriteLifecycle", detectedVariant: "skip-empty-trash-on-throw" })]);

    const detachedTrash = apiSrc.replace("ctx.waitUntil(store.emptyTrash(", "void (store.emptyTrash(");
    expect(detachedTrash).not.toBe(apiSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { api: detachedTrash }))
      .toEqual([expect.objectContaining({ model: "ApiWriteLifecycle", detectedVariant: "skip-empty-trash-on-throw" })]);
  });

  test("code-to-model conformance requires a terminal inventory page and rejects cursor cycles", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const inventory = readFileSync(join(process.cwd(), "scripts/storage-inventory.mjs"), "utf8");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { inventory })).toEqual([]);
    const prematureReturn = inventory.replace('typeof info?.is_truncated !== "boolean"', "false");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { inventory: prematureReturn }))
      .toEqual([expect.objectContaining({ model: "InventoryPagination", detectedVariant: "finish-incomplete-page" })]);
    const cursorCycle = inventory.replace("cursors.has(next)", "next === cursor");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { inventory: cursorCycle }))
      .toEqual([expect.objectContaining({ model: "InventoryPagination", detectedVariant: "follow-repeated-cursor" })]);
  });

  test("code-to-model conformance rejects src/store.ts regressions on EraseSweepLifecycle", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");

    const missingSweepDel = storeSrc.replace(
      'const clearSweep = this.db.prepare("DELETE FROM erase_sweeps WHERE slug = ?").bind(slug);',
      "// removed",
    );
    expect(missingSweepDel).not.toBe(storeSrc);
    expect(detectCodeDeviationsFromSource(missingSweepDel, tokenSrc))
      .toEqual([expect.objectContaining({ model: "EraseSweepLifecycle", detectedVariant: "delete-sweep-before-r2-delete" })]);

    const earlySweepDel = storeSrc.replace(
      "    for (let i = 0; i < names.length; i += 1000) await this.bodies.delete(names.slice(i, i + 1000));",
      '    await this.db.prepare("DELETE FROM erase_sweeps WHERE slug = ?").bind(slug).run();\n    for (let i = 0; i < names.length; i += 1000) await this.bodies.delete(names.slice(i, i + 1000));',
    );
    expect(earlySweepDel).not.toBe(storeSrc);
    expect(detectCodeDeviationsFromSource(earlySweepDel, tokenSrc))
      .toEqual([expect.objectContaining({ model: "EraseSweepLifecycle", detectedVariant: "delete-sweep-before-r2-delete" })]);

    const noBackoff = storeSrc.replace("UPDATE erase_sweeps SET due_at = ${CLOCK} + 300000 WHERE slug = ?", "SELECT 1 WHERE slug = ?");
    expect(noBackoff).not.toBe(storeSrc);
    expect(detectCodeDeviationsFromSource(noBackoff, tokenSrc))
      .toEqual([expect.objectContaining({ model: "EraseSweepLifecycle", detectedVariant: "no-backoff-hol-block" })]);
  });

  test("code-to-model conformance rejects src/zip.ts and src/state-machines.ts regressions on ZipInflateAbort", () => {
    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const zipSrc = readFileSync(join(process.cwd(), "src/zip.ts"), "utf8");
    const smSrc = readFileSync(join(process.cwd(), "src/state-machines.ts"), "utf8");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { zip: zipSrc, stateMachines: smSrc })).toEqual([]);

    const swallowErr = zipSrc.replace(
      "    if (err instanceof SiteError) throw err;\n    if (isZipBatchAborted(batch)) return;",
      "    if (isZipBatchAborted(batch)) return;\n    if (err instanceof SiteError) throw err;",
    );
    expect(swallowErr).not.toBe(zipSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { zip: swallowErr }))
      .toEqual([expect.objectContaining({ model: "ZipInflateAbort", detectedVariant: "swallow-error-on-abort" })]);

    const leakLock = zipSrc.replace("      reader.releaseLock();\n", "");
    expect(leakLock).not.toBe(zipSrc);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { zip: leakLock }))
      .toEqual([expect.objectContaining({ model: "ZipInflateAbort", detectedVariant: "forget-release-lock" })]);
  });

  test("real SQLite: Store.drainEraseSweeps backs off failing slug so later due slug completes", async () => {
    const env = fakeEnv();
    const origDelete = env.bucket.delete.bind(env.bucket);
    const flakyBucket = {
      ...env.bucket,
      delete: async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        if (list.some((k) => k.startsWith("bodies/S1/"))) throw new Error("transient R2 failure");
        await origDelete(keys);
      },
    } as unknown as R2Bucket;
    await env.bucket.put("bodies/S1/k1", "v1");
    await env.bucket.put("bodies/S2/k2", "v2");
    const now = Date.now();
    env.sqlite.prepare("INSERT INTO erase_sweeps (slug, due_at) VALUES (?, ?), (?, ?)").run("S1", now - 1000, "S2", now - 500);

    const store = new Store(env.db, flakyBucket);
    expect(await store.drainEraseSweeps()).toBe(1);
    expect(env.objects.has("bodies/S2/k2")).toBe(false);
    expect(env.objects.has("bodies/S1/k1")).toBe(true);
    const remaining = env.rows("SELECT slug, due_at FROM erase_sweeps") as { slug: string; due_at: number }[];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.slug).toBe("S1");
    expect(remaining[0]!.due_at).toBeGreaterThan(now + 200_000);
  });

  test("scheduled() bounds erase-sweep pass to 10 slugs and stays under Workers Free 50 D1 call cap even with 20x100-body sweeps + 250 trash rows", async () => {
    const env = fakeEnv();
    const now = Date.now();
    for (let i = 0; i < 20; i++) {
      const slug = `SWEEP${String(i).padStart(7, "0")}`;
      for (let b = 0; b < 100; b++) {
        await env.bucket.put(`bodies/${slug}/k${b}`, "v");
      }
      env.sqlite.prepare("INSERT INTO erase_sweeps (slug, due_at) VALUES (?, ?)").run(slug, now - 1000 + i);
    }
    for (let i = 0; i < 250; i++) {
      const key = `bodies/TRASH0000000/k${i}`;
      await env.bucket.put(key, "v");
      env.sqlite.prepare("INSERT INTO trash (body_key, size, due_at, nonce) VALUES (?, 20480, ?, 'n1')").run(key, now - 1000);
    }
    let d1RpcCalls = 0;
    let inBatch = false;
    const origPrepare = env.db.prepare.bind(env.db);
    const origBatch = env.db.batch.bind(env.db);
    const countedDb = {
      ...env.db,
      prepare: (sql: string) => {
        const stmt = origPrepare(sql);
        const wrap = (s: D1PreparedStatement): D1PreparedStatement => ({
          ...s,
          bind: (...args: unknown[]) => wrap(s.bind(...args)),
          first: async <T = unknown>(col?: string) => { if (!inBatch) d1RpcCalls++; return (col === undefined ? s.first<T>() : s.first<T>(col)) as Promise<T>; },
          all: async <T = Record<string, unknown>>() => { if (!inBatch) d1RpcCalls++; return s.all<T>(); },
          run: async <T = Record<string, unknown>>() => { if (!inBatch) d1RpcCalls++; return s.run<T>(); },
        }) as unknown as D1PreparedStatement;
        return wrap(stmt);
      },
      batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
        d1RpcCalls++;
        inBatch = true;
        try { return await origBatch<T>(stmts); } finally { inBatch = false; }
      },
    } as unknown as D1Database;
    await worker.scheduled({} as ScheduledController, { DB: countedDb, BODIES: env.bucket } as never);
    expect(d1RpcCalls).toBeLessThanOrEqual(43);
    expect(env.rows("SELECT slug FROM erase_sweeps")).toHaveLength(10);
    expect(env.rows("SELECT body_key FROM trash")).toHaveLength(0);
  });
});

describe("explicit state machines in src/state-machines.ts", () => {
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

  test("ZipInflateBatch cancels active readers exactly once on abort and tracks lock release", () => {
    const cancelled: string[] = [];
    const batch = createZipInflateBatch<string>();
    expect(isZipBatchAborted(batch)).toBe(false);
    expect(registerZipReader(batch, "r1")).toBe(true);
    expect(registerZipReader(batch, "r2")).toBe(true);
    abortZipBatch(batch, (r) => cancelled.push(r));
    abortZipBatch(batch, (r) => cancelled.push(r));
    expect(isZipBatchAborted(batch)).toBe(true);
    expect(cancelled).toEqual(["r1", "r2"]);
    expect(registerZipReader(batch, "r3")).toBe(false);
    releaseZipReader(batch, "r1");
    releaseZipReader(batch, "r2");
    releaseZipReader(batch, "r3");
    expect(batch.readers.size).toBe(0);
  });

  test("EraseSweepLifecycle and EraseWorkflow enforce valid transitions and outcomes", () => {
    let sweep = transitionEraseSweep("absent", "enqueued");
    expect(sweep).toBe("due");
    sweep = transitionEraseSweep(sweep, "sweep_failed");
    expect(sweep).toBe("backed_off");
    sweep = transitionEraseSweep(sweep, "backoff_elapsed");
    expect(sweep).toBe("due");
    sweep = transitionEraseSweep(sweep, "bodies_deleted");
    expect(sweep).toBe("absent");
    expect(() => transitionEraseSweep("absent", "sweep_failed")).toThrow(/Invalid EraseSweep transition/);

    expect(decideEraseShareOutcome(1, 1)).toBe("erased");
    expect(decideEraseShareOutcome(0, 1)).toBe("stale-sign-in");
    expect(decideEraseShareOutcome(0, 0)).toBe("not-found");

    let wf = transitionEraseWorkflow({ phase: "init" }, { type: "check_origin", sameOrigin: true });
    wf = transitionEraseWorkflow(wf, { type: "check_sign_in", fresh: true });
    wf = transitionEraseWorkflow(wf, { type: "load_target", found: true });
    wf = transitionEraseWorkflow(wf, { type: "check_confirm", confirmed: true });
    wf = transitionEraseWorkflow(wf, { type: "commit_erase", outcome: "erased" });
    expect(wf).toEqual({ phase: "erased", sweepPhase: "due" });
  });

  test("ShareSettingsConcurrency enforces expectedRevision, stale-sign-in precedence, and conflict recovery", () => {
    expect(resolveExpectedSettingsRevision(true, undefined)).toBe(-1);
    expect(resolveExpectedSettingsRevision(false, undefined)).toBeUndefined();
    expect(resolveExpectedSettingsRevision(true, 42)).toBe(42);
    expect(decideShareSettingsOutcome(false, 1, true)).toBe("stale");
    expect(decideShareSettingsOutcome(false, 1, false)).toBe("stale");
    expect(decideShareSettingsOutcome(false, 0, true)).toBe("conflict");
    expect(decideShareSettingsOutcome(false, 0, false)).toBe("missing");
    expect(decideShareSettingsOutcome(true, 0, true)).toBe("saved");

    let s = transitionShareSettings(initialShareSettingsState(), { type: "load", found: true, revision: 10 });
    expect(s).toEqual({ phase: "loaded", revision: 10 });
    s = transitionShareSettings(s, { type: "submit", hasAccessChange: true, expectedRevision: 10 });
    s = transitionShareSettings(s, { type: "resolve", updated: false, revocationsFound: 0, existingFound: true, nextRevision: 11 });
    expect(s).toEqual({ phase: "conflicted", revision: 11 });
    s = transitionShareSettings(s, { type: "load", found: true, revision: 11 });
    s = transitionShareSettings(s, { type: "submit", hasAccessChange: true, expectedRevision: 11 });
    s = transitionShareSettings(s, { type: "resolve", updated: true, revocationsFound: 0, existingFound: true, nextRevision: 12 });
    expect(s).toEqual({ phase: "saved", revision: 12 });
    s = transitionShareSettings(s, { type: "submit", hasAccessChange: false });
    s = transitionShareSettings(s, { type: "resolve", updated: false, revocationsFound: 1, existingFound: true });
    expect(s).toEqual({ phase: "stale" });
    expect(() => transitionShareSettings(s, { type: "load", found: true, revision: 13 })).toThrow(/Invalid ShareSettingsConcurrency/);
  });

  test("tla-ts executable models reject deliberately broken decisions (non-vacuous invariants)", async () => {
    vi.resetModules();
    vi.doMock("../src/state-machines.ts", async () => {
      const actual = await vi.importActual<typeof import("../src/state-machines.ts")>("../src/state-machines.ts");
      return {
        ...actual,
        classifyShareSettingsClientError: () => ({ kind: "show_generic" as const }),
        decideBoardRequestFailure: () => "retry" as const,
        decideBodyCacheRead: () => "miss" as const,
        verifyCasUploadBlob: () => true,
      };
    });
    const settingsModel = await import("../formal/tla-ts/ShareSettingsClient.tla.ts");
    settingsModel.startSave();
    settingsModel.settleSave("http_401");
    expect(settingsModel.save401ExpiresSession()).toBe(false);
    settingsModel.startReload();
    settingsModel.settleReload("session_expired");
    expect(settingsModel.reload401ExpiresSession()).toBe(false);

    const boardModel = await import("../formal/tla-ts/BoardRequest.tla.ts");
    boardModel.choose(false);
    boardModel.settle(1, "auth401");
    expect(boardModel.auth401ExpiresAndNeverRetries()).toBe(false);

    const cacheModel = await import("../formal/tla-ts/BodyCacheLifecycle.tla.ts");
    cacheModel.requestAuth(false);
    cacheModel.serveFromCache();
    expect(cacheModel.neverServesUnauthorized()).toBe(false);

    const casModel = await import("../formal/tla-ts/CasUploadNegotiation.tla.ts");
    casModel.checkBlobs();
    casModel.mutateDiskMidPublish();
    casModel.uploadMissingBlob();
    casModel.publishManifest();
    expect(casModel.neverPublishesWithoutVerifiedUpload()).toBe(false);
    vi.doUnmock("../src/state-machines.ts");
    vi.resetModules();
  });

  test("verifyCasUploadBlob agrees with readVerifiedCasBlob and AST conformance rejects Worker/CLI regressions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "htmlgate-cas-agree-"));
    try {
      const fullPath = join(dir, "a.txt");
      const bytes = Buffer.from("hello-cas");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(fullPath, bytes);
      expect(verifyCasUploadBlob(sha256, bytes.length, sha256, bytes.length)).toBe(true);
      expect(await readVerifiedCasBlob({ path: "a.txt", fullPath, shownPath: "a.txt", sha256, size: bytes.length })).toEqual(new Uint8Array(bytes));
      expect(verifyCasUploadBlob(sha256, bytes.length + 1, sha256, bytes.length)).toBe(false);
      await expect(readVerifiedCasBlob({ path: "a.txt", fullPath, shownPath: "a.txt", sha256, size: bytes.length + 1 })).rejects.toMatchObject({ code: "file_changed" });
      const badSha = "0".repeat(64);
      expect(verifyCasUploadBlob(badSha, bytes.length, sha256, bytes.length)).toBe(false);
      await expect(readVerifiedCasBlob({ path: "a.txt", fullPath, shownPath: "a.txt", sha256: badSha, size: bytes.length })).rejects.toMatchObject({ code: "file_changed" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const storeSrc = readFileSync(join(process.cwd(), "src/store.ts"), "utf8");
    const tokenSrc = readFileSync(join(process.cwd(), "scripts/token.mjs"), "utf8");
    const cliFiles = readFileSync(join(process.cwd(), "packages/cli/src/files.ts"), "utf8");
    const cliApi = readFileSync(join(process.cwd(), "packages/cli/src/api.ts"), "utf8");
    const index = readFileSync(join(process.cwd(), "src/index.ts"), "utf8");
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { cliFiles, cliApi, index })).toEqual([]);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { cliFiles: cliFiles.replace("actualSha !== ref.sha256", "false") }))
      .toEqual([expect.objectContaining({ model: "CasUploadNegotiation", detectedVariant: "skip-toctou-digest-check" })]);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { cliApi: cliApi.replace("zipCasRefs(", "writeZip(") }))
      .toEqual([expect.objectContaining({ model: "CasUploadNegotiation", detectedVariant: "publish-with-missing-blob" })]);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { index: index.replace("cfg.bodyCacheEnabled === true ? (ctx?.exports", "true ? (ctx?.exports") }))
      .toEqual([expect.objectContaining({ model: "BodyCacheLifecycle", detectedVariant: "cache-before-auth" })]);
    const missingShareAuth = index.replace(
      "  const version = await store.viewableVersion(cfg.author, slug, prefix === \"p\", requested, reader ?? undefined);",
      "  const version = null as unknown as Awaited<ReturnType<Store[\"viewableVersion\"]>>;",
    );
    expect(missingShareAuth).not.toBe(index);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { index: missingShareAuth }))
      .toEqual([expect.objectContaining({ model: "BodyCacheLifecycle", detectedVariant: "cache-before-auth" })]);
    const commentedErasePurge = index.replace(
      "    purgeShareCache(ctx, slug, cfg.bodyCacheEnabled === true);",
      "    // purgeShareCache(ctx, slug, cfg.bodyCacheEnabled === true);",
    );
    expect(commentedErasePurge).not.toBe(index);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { index: commentedErasePurge }))
      .toEqual([expect.objectContaining({ model: "BodyCacheLifecycle", detectedVariant: "serve-stale-after-erase" })]);
    const commentedExpirePurge = index.replace(
      "    if (expiredSlugs.size > 0) purgeShareCache(ctx, expiredSlugs, trackCache);",
      "    // if (expiredSlugs.size > 0) purgeShareCache(ctx, expiredSlugs, trackCache);",
    );
    expect(commentedExpirePurge).not.toBe(index);
    expect(detectCodeDeviationsFromSource(storeSrc, tokenSrc, { index: commentedExpirePurge }))
      .toEqual([expect.objectContaining({ model: "BodyCacheLifecycle", detectedVariant: "serve-stale-after-erase" })]);
  });
});
