# v0.6.0 Execution Progress

- **Started:** 2026-12-10 on branch `t3/cloudflare-artifacts-improvement-plan` (`4ebbcff`, synced with `origin/main`).
- **Design basis:** `docs/research/2026-artifacts-and-platform.md` + Plans `019`–`022`.

## Log
- **Phase 0:** Origin verified clean (`4ebbcff`); `cf` CLI placement flags inspected; Node 26 Ed25519 seed wrapping + 2 MiB HTML vs JSON + 10 MiB ZIP CRC vs CAS 5-version dedup (`71.9%` savings) probed; updated `docs/research/storage.md`, wrote `docs/research/2026-artifacts-and-platform.md`, wrote plans `019`–`022`, initialized `progress.md` and `tests.json`.
- **Phase 1:** Implemented `migrations/0013_token_scopes.sql` (`role`, `expires_at`, `share_slug`, `max_expiry_days`, `allow_public_write`, `public_key`, `shares.created_by_token_id`), Ed25519 capability chain engine (`src/capability.ts` + `packages/cli/src/capability.ts` + `scripts/token.mjs` `hgcap1d`/`hgcap1p`/`hgcap1b` + CLI `tokens attenuate`), D1 commit-time scope/public fences (`src/store.ts`, `src/api.ts`), `/tokens` SSR + interactive React board controls (`src/pages.ts`, `src/ui/`), `TokenScopeEnforcement.{tla,cfg}`, 7 mutation anchors (341 unique total), and `scripts/cli-install.mjs` temp-file tar extraction fix. Verified `test/cli-brew.test.ts` (91/91), `test/token-scopes.test.ts`, `test/capability-tokens.test.ts`, `test/formal-verification.test.ts` (73/73), `test/store-share-upgrade.test.ts`, `test/store-tokens.test.ts`, `test/browser.test.ts` (12/12), and 80/81 files (1561/1562 run tests) in `pnpm run check` prior to final `CHANGELOG.md` version check.
- **Phase 2:** Pending.
- **Phase 3:** Pending.
- **Phase 4:** Pending.
- **Phase 5:** Pending.
- **Phase 6:** Pending.
