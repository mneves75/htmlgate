# Progress — htmlgate v0.9.0 Deep Overhaul

Branch: `t3/perf-hillclimb-formal-audit-cleanup` (from `d8ff0a6` / `v0.8.1`).

## Baselines (v0.8.1 / `d8ff0a6`)
- `pnpm run build:ui --check`: PASS (`boards` 109.4 KB JS / 19.1 KB CSS; `settings` 95.9 KB JS / 6.2 KB CSS)
- `pnpm run lint`: PASS (0 violations)
- `pnpm run verify:model`: PASS (15 TLA+ models, 66/66 bug replays caught)
- `pnpm typecheck`: PASS (`tsc` 7.0.2)
- `pnpm run test:oracles`: PASS (223/223 in 1.63s)
- `pnpm test`: PASS (90 files, 1756 tests in 202.26s)
- `cccc --no-cache --min 0 src packages/cli/src site/src`: 49 files, 963 functions, 0 parse errors; cog sum=3630, max=134, p90=11, p95=19; cyc sum=4198, max=108
- LOC: 14,703 source lines (`src`, `site/src`, `packages/cli/src`, excl. `generated-assets.ts`), 23,378 test lines
- V8 Memory (`node --expose-gc .scratch/mem-bench.bundle.mjs`):
  - `worker writeStoreZip (100x100KiB)`: peakHeapDelta=0.53 MiB, peakArrayBufDelta=19.55 MiB, peakRssDelta=26.59 MiB, peakTotal=93.72 MiB
  - `cli readFolderFiles (500x~50KiB)`: peakHeapDelta=1.25 MiB, peakArrayBufDelta=27.40 MiB, peakRssDelta=25.22 MiB, peakTotal=120.48 MiB
- Cold Wire Bytes (`docs/perf/raw/0.8.0.tsv`): 668,539 B across 32 core cold navigations (target `<= 334,270 B`)
- Bun 1.5 AOT probe (CLI `--version`, median of 5): Node 26 `107.8 ms / 59.1 MB RSS` vs Bun AOT `31.0 ms / 27.5 MB RSS` (`57.8 MB` binary vs `30 KB` source tarball)
- Live Cloudflare read-only snapshot:
  - `htmlgate` (`app.htmlgate.com`): version `90314d03-a509-4679-9393-f318816cec47` (`2026-12-18`), `subdomain.enabled: false`, `previews_enabled: false`
  - `htmlgate-site` (`htmlgate.com`): version `efe58f0b-691f-48cd-b5c3-415c9ea35e15` (`2026-12-12`, serving `0.6.2`)
  - `htmlgate-site-preview`: `subdomain.enabled: false`, `previews_enabled: false`
  - `htmlgate-staging`: absent (404)
  - Blocker for Instance deploy on `Mac-mini-de-Marcus`: `.instance/production.json` lives on `MacBook Pro M5 de Marcus`

## Phase Checklist
- [x] Phase 0: Handoff saved (`2eca4cd9-223c-4cc0-adaf-0b482d16ae1f`), baselines captured (`669,461 B` cold core 32 navs; `693,069 B` w/ interactions; warm inconclusive at load 10.1), `init.sh`, `progress.md`, `tests.json`, `plans/025-v090-deep-overhaul.md`, `docs/research/deterministic-vs-llm-audit.md`
- [x] Phase 1: Force-updated dependencies (`typescript@7.1.2`, `wrangler@4.177.0`, `cf@1.4.0`, `everystate@0.4.14`, `pnpm@12.31.0`, `@cloudflare/workers-types@5.20261223.1`, `@tanstack/oracles@0.0.11`, `agent-browser@0.45.1`, `playwright-core@1.66.1`, `@types/react@19.3.4`, `@ui-sdk/*@0.1.0-beta.26`, `fast-check@4.11.1` — `fast-check@5.0.1` rejected because `@tanstack/oracles@0.0.11` calls removed `fc.asyncProperty` and imports `asyncDefaultReportMessage`), synced `Formula/htmlgate.rb` TS 7.1.2 SHA-256s and `test/cli-brew.test.ts`
- [x] Phase 2: Added `tla@0.0.23` (7+ days old, 0 vulns), reproduced pre-fix `ShareSettingsApp` counterexample via `tla-ts` (`save401ExpiresSession` violated at State 3), extracted pure helpers into `src/state-machines.ts`, fixed `ShareSettingsApp.tsx` `save()` + `handleReloadLatest()` session expiry & `stale_sign_in`, updated `use-request.ts` to use `decideBoardRequestFailure`, expanded `everystate` suite to **18 TLA+ models / 76/76 bug replays** + **4/4 executable `tla-ts` models**, updated `docs/historical-regressions.json` through `d8ff0a6`, added browser regression test in `test/ui-app.test.ts`
- [x] Phase 3: Zero-framework vanilla TS Author UI (removed `@ui-sdk/*`, `react`, `react-dom`, `preact` — 0 frontend runtime deps), 4 routes × 2 locales (`shares.en.js` 28.9 KB, `metrics.en.js` 29.2 KB, `tokens.en.js` 24.7 KB, `settings.en.js` 16.9 KB), split CSS + single-source SSR extraction, SSR DOM hydration with compact `#htmlgate-boot`, `site/public/legal.css` + trimmed `site/public/style.css` (18,740 B), `-workers 1` fix for `tla@0.0.23`, `bench --cold` 468,759 B (`workerd 4.177`, Author recv `-50.2%` 402,865 -> 200,584 B, est `~376 KB` `br-11`), 0 unexpected shifts / 0 overflow / 0 errors across 64 cold navs + 42 polish cells (`settings` mobile long-title overflow fixed)
- [x] Phase 4: Streaming ZIP/CAS memory overhaul (`streamStoreZip` `peakArrayBufDelta` 19.55 -> 0.59 MiB = `33.1x`; CLI `scanFolderFiles` + pooled 64 KiB `HASH_BUF` 27.40 -> 0.01 MiB = `2,740x`; TOCTOU `readVerifiedCasBlob` `file_changed: 7`), single-pass CLI `writeZip`, Bun 1.5 `build:cli:aot` target (`dist/htmlgate --version` -> `0.8.1`), `pages.ts` `ENC` hoist + `notFoundPage` memo, `cccc` cognitive complexity refactor (max `134 -> 30`, `>30: 19 -> 0`, sum `3794 -> 3042`, src LOC `14,703 -> 13,796`), solo warm bench inconclusive (host load 10.4–12.5, 10/13 routes < 50 ms p95), 273/273 affected tests + 356/356 mutate anchors + 18/76/4 formal checks PASS
- [x] Phase 5: Fixed `vitest.config.ts` & `test/global-setup.ts` `--exclude` arg parsing bug (previously throttled `maxWorkers=1` = 418.9s), split into `inproc` (54 files, `maxWorkers=8`, `groupOrder=0`, `test/inproc-setup.ts` preserving `HTMLGATE_MUTATION_TEARDOWN`) + `worker` (36 files, `maxWorkers=4`, `groupOrder=1`), created `test/pw.ts` persistent `playwright-core` launcher with CSP-safe `waitForExpr`, migrated `historical-theme-properties.test.ts` (4.45s->0.78s), `site.test.ts` 13-viewport loop, and non-axe flows of `browser.test.ts`/`ui-app.test.ts` (all `axeViolations` WCAG 2.2 AA audits kept), fixed `test/reviewer-redesign-home.test.ts` `rowSlugs` regex, parallelized fast gates in `.github/workflows/release-validation.yml`, audited `mneves-prune-tests` (0 redundant/past/skipped tests deleted; updated stale `ui-sdk` comment in `ui-app.test.ts:450`). Full 90-file suite dropped `202.26s -> 83.74s` (**2.42x**) — 77/77 migrated tests PASS on re-run
- [~] Phase 6: Bumped `0.9.0` (`RELEASE_DATE = 2026-12-27`), formula `fbcd40eb...tar`, `bench --cold` `469,348 B` (`201,193 B` Author recv = `-50.1%`, 0 shifts/overflow/errors), `bench --cold --extra` EXIT 0, warm bench load `8.2/8.7` (9/13 `< 50 ms` p95), `audit` 0 vulns, `gitleaks d8ff0a6..HEAD` 0 leaks; pending `pnpm run check`, full `mutate`, cross-model `code-review`, `mneves-security` gate
- [ ] Phase 7: Bump `0.9.0`, sync docs/formula/perf records, close handoff, merge `main`, tag `v0.9.0`, push, verify staging off, cleanup, SIM, `self-learning-agent`, `relembra`, Feynman report + OpenBot
