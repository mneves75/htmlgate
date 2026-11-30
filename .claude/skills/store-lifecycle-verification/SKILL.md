---
name: store-lifecycle-verification
description: Formally verifies htmlgate's 5 core state machines (Store lifecycle, revocation containment, ticket access, setup ownership, and viewer/PDF isolation) in TLA+ via everystate plus AST code-to-model conformance. Use whenever editing src/store.ts, src/index.ts, src/pages.ts, scripts/token.mjs, or scripts/setup.mjs.
---

# Formal State-Machine Verification (TLA+ / `everystate`)

This skill verifies htmlgate's concurrency, containment, access-control, bootstrap-ownership, and sandbox-isolation invariants across **5 explicit TLA+ specifications** (`formal/tla/*.tla`) checked by the pinned Rust model checker `everystate@0.4.3`, paired with AST code-to-model conformance checks in `formal/verify.ts`.

## Coverage record

- **Sync commit:** `6d5b9ee` (v0.2.0)
- **Models (`formal/tla/`):**
  1. `StoreLifecycle.tla` (119,822 distinct states, 483,302 generated): `createShare`, `addVersion`, `UploadFail`, `SoftDeleteShare`, `expire`, `countView`, `eraseShare`, `emptyTrash` with `(body_key, due_at, nonce)` CAS, 2 writers, 2 emptyTrash workers.
  2. `RevokeAllContainment.tla` (120 distinct states): single-token revocation (`RevokeTok1Only` with sibling `tok2Live`), emergency `revoke-all`, in-flight API writes, in-flight `POST /tokens`, and in-flight `POST /erase`.
  3. `TicketAccess.tla` (320 distinct states): Gated site ticket validation, live Allowlist check, expiry + 24h navigation-only grace redirect, and Public `/p/` prefix isolation.
  4. `SetupOwnership.tla` (60 distinct states): account parity, ownership proof before migrations, closed bootstrap deploy before Access app, `TICKET_KEY` provisioning.
  5. `ViewerExport.tla` (240 distinct states): zero-script viewer CSP, opaque sandbox on all Share content, `allow-modals` restricted strictly to `/pdf`, and `NoTicketInPrintableUrl`.
- **Negative controls:** 25 bug replays (`--replay-bugs`), each required to fail with exit code 12 on its exact expected TLA+ invariant.

## How to run

```sh
pnpm run verify:model
```

Runs AST conformance checks across `src/store.ts`, `src/index.ts`, `src/pages.ts`, `scripts/token.mjs`, and `scripts/setup.mjs`, model-checks all 5 TLA+ specs with `everystate` (60s timeout, `EVERYSTATE_BINARY` stripped, completion banner + positive state count required), and replays all 25 bug variants.
