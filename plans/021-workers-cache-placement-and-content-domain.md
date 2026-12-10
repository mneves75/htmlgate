# Plan 021: Opt-In Workers Cache BodyCache, Creation-Time Placement, & Optional contentDomain

**Goal:** Enable optional sub-10ms edge byte caching for immutable bodies without weakening D1-first access control, surface creation-time D1/R2 regional hints cleanly, and support an optional dedicated content origin.

## Opt-In `BodyCache` `WorkerEntrypoint`
- Add named `BodyCache extends WorkerEntrypoint<Env>` in `src/index.ts`:
  - Serves immutable R2 bodies/files with `Cache-Control: public, max-age=31536000, immutable` and `Cache-Tag: share-<slug>`.
  - Provides `purgeShare(slug)` calling `ctx.cache.purge({ tags })` triggered on `eraseShare` and expiry cleanup.
- Gateway `default` Worker keeps D1 auth first (`0 ms` stale window), calls `ctx.exports.BodyCache.fetch(...)` ONLY when `BODY_CACHE_ENABLED === "1"` and ONLY after auth succeeds, stripping `Cookie`/`Authorization`.
- `scripts/setup.mjs` generates `"exports": { "default": { "cache": { "enabled": false } }, "BodyCache": { "cache": { "enabled": true } } }` only when `instance.json` sets `"bodyCache": true` (default `false` to preserve Workers Free request quota and allow staging Access verification).

## Creation-Time Placement & Optional `contentDomain`
- `scripts/setup.mjs`: optional `d1Location` (`--primary-location-hint`), `r2Location` (`--location-hint`), `r2Jurisdiction` (`--cf-r2-jurisdiction`); explicitly rejects `"sam"` upfront with actionable message (`enam` nearest for South America).
- Optional `contentDomain` in `instance.json`: requires `domain`, distinct hostname, verified via `checkDomain`, serves ONLY `/f/*`, `/p/*`, `/c/<ticket>/raw` on `contentDomain` while refusing management routes (`404`), and frames Viewer iframes from `https://<contentDomain>/...` with opaque sandbox preserved (`allow-same-origin` still forbidden).

## Verification
- `test/content-domain-and-cache.test.ts`, `test/operator.test.ts`, updated TLA+ models (`ViewerExport.tla`/`TicketAccess.tla`/`SetupOwnership.tla`), and mutation anchors.
