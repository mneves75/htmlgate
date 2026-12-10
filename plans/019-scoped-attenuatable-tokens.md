# Plan 019: Scoped & Offline-Attenuatable Ed25519 Publisher Tokens

**Goal:** Eliminate all-powerful bearer tokens for routine AI agent publishing while keeping `0` extra D1 roundtrips per request and zero private keys in D1.

## Schema (`migrations/0013_token_scopes.sql`)
- Add to `tokens`: `role TEXT NOT NULL DEFAULT 'full' CHECK (role IN ('full', 'publisher', 'slug_writer'))`, `expires_at INTEGER`, `share_slug TEXT`, `max_expiry_days INTEGER`, `allow_public_write INTEGER NOT NULL DEFAULT 0`, `public_key TEXT`.
- Add to `shares`: `created_by_token_id TEXT`, plus partial index `shares_author_token(author, created_by_token_id) WHERE deleted_at IS NULL`.

## Cryptography (`src/capability.ts`)
- Pure Web Crypto Ed25519 capability tokens:
  - `hgcap1d.<payload>`: client/agent-held delegatable credential containing `{ v: 1, id, sk, chain }`. Refused on the wire so private keys never travel as static headers.
  - `hgcap1p.<id>.<chain_b64>.<ts>.<sig_b64>`: per-request Proof-of-Possession signed by terminal leaf `sk` over method + pathname + `ts` (`+-300s`).
  - `hgcap1b.<id>.<chain_b64>.<seal_sig_b64>`: sealed non-delegatable bearer signed over `"htmlgate-bearer-v1"` with leaf `sk` destroyed (`--bearer` for CI/`curl`).
- Chain depth capped at `4`; header length `<= 4096 B`; monotonic caveat intersection (`full > publisher > slug_writer`, immutable `share_slug`, `min(expires_at)`, `min(max_expiry_days)`, `&& allowPublicWrite`).

## Commit-Time Fences (`src/store.ts`, `src/api.ts`)
- `AUTH_DIGEST` / `LIVE_TOKEN` enforce `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > CLOCK)`.
- `addVersion` enforces `AND (public = 0 OR ?)` so non-`allowPublicWrite` tokens cannot update already-Public Shares even mid-flight.
- `publisher` restricted to Shares with `created_by_token_id = token.id` and metadata-only `PATCH`; `slug_writer` restricted to `token.share_slug` (`404` on other slugs, scoped `listShares` counts and rows).
- Token `max_expiry_days` intersects `MIN(instance.maxExpiryDays, token.maxExpiryDays)`.
- CLI `htmlgate token attenuate` derives narrowed offline credentials with zero server roundtrips; `redact()` redacts both `hg_` and `hgcap1*` secrets.

## Verification
- `formal/tla/TokenScopeEnforcement.tla` + bug replays in `formal/verify.ts`.
- E2E matrix (`test/token-scopes.test.ts`, `test/capability-tokens.test.ts`), `test/roundtrips.test.ts`, and mutation anchors in `scripts/mutate.mjs`.
