---
name: store-lifecycle-verification
description: Formally verifies htmlgate's 8 core state machines (Store lifecycle, revocation containment, ticket access, setup ownership, viewer/PDF isolation, API write recheck, hard-erase R2 sweep durability, and zip inflate abort) in TLA+ via everystate plus AST code-to-model conformance. Use whenever editing src/store.ts, src/api.ts, src/zip.ts, src/state-machines.ts, src/index.ts, src/pages.ts, scripts/token.mjs, or scripts/setup.mjs.
---

# Formal State-Machine Verification (TLA+ / `everystate`)

This skill verifies htmlgate's concurrency, containment, access-control, bootstrap-ownership, sandbox-isolation, API write-recheck, erase-sweep durability, and zip-abort invariants across **8 explicit TLA+ specifications** (`formal/tla/*.tla`) checked by the pinned Rust model checker `everystate@0.4.3`, paired with AST code-to-model conformance checks in `formal/verify.ts` and explicit transition tables in `src/state-machines.ts`.

## Coverage record

- **Models (`formal/tla/`):**
  1. `StoreLifecycle.tla` (119,822 distinct states, 483,302 generated): `createShare`, `addVersion`, `UploadFail`, `SoftDeleteShare`, `expire`, `countView`, `eraseShare`, `emptyTrash` with `(body_key, due_at, nonce)` CAS, 2 writers, 2 emptyTrash workers.
  2. `RevokeAllContainment.tla` (120 distinct states): single-token revocation (`RevokeTok1Only` with sibling `tok2Live`), emergency `revoke-all`, in-flight API writes, in-flight `POST /tokens`, and in-flight `POST /erase`.
  3. `TicketAccess.tla` (320 distinct states): Gated site ticket validation, live Allowlist check, expiry + 24h navigation-only grace redirect, and Public `/p/` prefix isolation.
  4. `SetupOwnership.tla` (60 distinct states): account parity, ownership proof before migrations, closed bootstrap deploy before Access app, `TICKET_KEY` provisioning.
  5. `ViewerExport.tla` (240 distinct states): zero-script viewer CSP, opaque sandbox on all Share content, `allow-modals` restricted strictly to `/pdf`, and `NoTicketInPrintableUrl`.
  6. `ApiWriteLifecycle.tla` (57 distinct states, 73 generated): write-limit gating (`missing_binding`/`rate_limited`/`limit_threw`/`allowed`), route execution with `finally` `emptyTrash`, concurrent token revocation, and fail-closed post-write `tokenLive` recheck (`401`/`503`).
  7. `EraseSweepLifecycle.tla` (58,914 distinct states, 297,922 generated): live/deleted/erased Shares, `erase_sweeps` ledger (`absent`/`due`/`backed_off`), unledgered R2 prefix objects, concurrent `waitUntil(eraseBodies)` & `scheduled(drainEraseSweeps)`, transient R2 failures + 5-min backoff, and in-flight upload racing `eraseShare`.
  8. `ZipInflateAbort.tla` (59 distinct states, 99 generated): concurrent inflate workers, reader lock states (`idle`/`reading`/`cancelled`/`released`), batch phase (`running`/`aborted`), oversize/corrupt/CRC error propagation, and `Promise.allSettled` barrier.
- **Negative controls:** 36 bug replays (`--replay-bugs`), each required to fail with exit code 12 on its exact expected TLA+ invariant.

## How to run

```sh
pnpm run verify:model
```

Runs AST conformance checks across `src/store.ts`, `src/api.ts`, `src/zip.ts`, `src/state-machines.ts`, `src/index.ts`, `src/pages.ts`, `scripts/token.mjs`, and `scripts/setup.mjs`, model-checks all 8 TLA+ specs with `everystate` (60s timeout, `EVERYSTATE_BINARY` stripped, completion banner + positive state count required), and replays all 36 bug variants.
