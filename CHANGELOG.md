# Changelog

All notable changes to htmlgate. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.9.1] - 2026-12-29

### Added

- Optional `rateLimitNamespaceBase` in `instance.json` (`1000`–`999999998`, default `1001`), assigning `WRITE_LIMIT` to `<base>` and `VIEW_LIMIT` to `<base + 1>` so co-hosted Workers in the same Cloudflare account can avoid sharing rate-limit namespaces.

## [0.9.0] - 2026-12-27

### Added

- Four executable `tla-ts` TypeScript state-machine models (`ShareSettingsClient`, `BoardRequest`, `BodyCacheLifecycle`, `CasUploadNegotiation`) and three matching TLA+ models (`18` `everystate` specifications, `76` negative-control bug replays).
- Opt-in Bun 1.5 AOT CLI compilation target (`pnpm run build:cli:aot`, `bun build --compile --aot`) producing a standalone binary while keeping the Node/Homebrew package as the default distribution.
- Vitest `inproc` (54 files, up to 8 workers, `test/inproc-setup.ts`) and `worker` (36 files, up to 4 workers, `test/global-setup.ts`) project split, plus a shared persistent `playwright-core` test launcher (`test/pw.ts`) with CSP-safe `waitForExpr`.

### Changed

- Replaced `@ui-sdk/*`, `react`, `react-dom`, and `preact` with a zero-framework vanilla TypeScript Author UI (`shares`, `metrics`, `tokens`, `settings`), split per route and per locale with flat zero-spread locale exports, split CSS, and SSR DOM hydration (`#htmlgate-boot`). Author 8-navigation received bytes dropped from `402,865 B` to `201,539 B` (`-50.0%` / `-49.97%`) even under `workerd 4.177` gzip; total 32-navigation cold core transfer dropped from `669,461 B` to `469,461 B` (est. `~376 KB` with production `br-11`; misses the `<= 334,270 B` target across all 32 navs).
- Split legal/error landing CSS into `site/public/legal.css` and trimmed `site/public/style.css` (`19,960 B` -> `18,740 B`).
- Switched Worker CAS ZIP downloads (`zipOf`) to streaming `streamStoreZip` (`peakArrayBufDelta` `19.55` -> `0.59 MiB`, `peakRssDelta` `26.59` -> `8.50 MiB`, `peakTotal` `93.72` -> `64.44 MiB`) and CLI directory scanning (`scanFolderFiles`) to streaming SHA-256 with a pooled 64 KiB buffer (`peakArrayBufDelta` `27.40` -> `0.01 MiB`, `peakRssDelta` `25.22` -> `2.94 MiB`, `peakTotal` `120.48` -> `69.00 MiB`) plus lazy `readVerifiedCasBlob` re-read with TOCTOU size + SHA-256 verification (`file_changed`, exit code `7`). Legacy CAS fallback reuses sequential `zipCasRefs` with `SITE_LIMITS.zipBytes` enforcement.
- Reduced maximum `cccc` cognitive complexity from `134` (`19` functions over `30`, sum `3,630` baseline / `3,794` post-UI) to `30` (`0` functions over `30`, sum `3,042`) and trimmed handwritten source LOC from `14,703` to `13,796`.
- Upgraded toolchain and dependencies: `pnpm@12.31.0`, `typescript@7.1.2` (with synced Homebrew formula SHA-256s), `wrangler@4.177.0`, `cf@1.4.0`, `everystate@0.4.14`, `@cloudflare/workers-types@5.20261223.1`, `@tanstack/oracles@0.0.11`, `agent-browser@0.45.1`, `playwright-core@1.66.1`, `fast-check@4.11.1`, and `tla@0.0.23`.
- Parallelized independent fast gates (`audit`, `build:ui --check && lint`, `verify:model`, `mutate --check`, `typecheck`, `test:oracles`) inside `.github/workflows/release-validation.yml`. Full 90-file test suite wall time dropped from `202.26s` to `83.74s`–`103.40s`.

### Fixed

- `ShareSettings` now clears private recipients and tags when save or reload hits `401`/`session_expired` without retrying, and distinguishes `stale_sign_in` on reload.
- Fixed `createRequestController` in `src/ui/dom.ts` so cache-hit navigations increment `seq`, preventing a canceled in-flight response from overwriting a cached selection.
- Fixed `tla-ts` and `BoardRequest.tla` invariants to bind directly to raw input outcomes rather than post-decision state or `BugVariant`, and added AST conformance checks for Worker `BodyCache` and CLI `CAS` verification.
- Fixed `vitest.config.ts`, `test/inproc-setup.ts`, and `test/global-setup.ts` to share `test/vitest-args.ts` (avoiding `--exclude <file>` being counted as a requested test file).
- Pinned `tla@0.0.23` execution in `formal/verify.ts` to `-workers 1` to avoid an upstream multi-worker transfer error.
- Fixed mobile horizontal overflow on `/shares/:slug/settings` and `[hidden]` display specificity on toolbar tags, achieving `0` unexpected layout shifts, `0` load and post-interaction overflow, and `0` errors across all 64 cold navigations on the frozen benchmark fixture and 42 responsive polish checks (5 sequential `aiforui.dev/polish` checks: `/break-ui`, `/fix-layout-shift`, `/mobile-native`, `/review-animations`, `/emil-design-eng`).

Older releases: [CHANGELOG at 0.9.1](https://github.com/mneves75/htmlgate/blob/v0.9.1/CHANGELOG.md).
