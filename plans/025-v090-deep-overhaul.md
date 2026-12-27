# Plan 025 — `htmlgate` v0.9.0 Deep First-Principles Overhaul

Commit baseline: `d8ff0a6` (`v0.8.1`). Branch: `t3/perf-hillclimb-formal-audit-cleanup`.

## 1. Principal-Engineer Framing (4 Parts)

1. **What a top professional does unasked here**:
   - Eliminates framework bloat (`@ui-sdk/*` + `preact/compat` = 63% of `boards.js` and 81% of `settings.js`) instead of micro-optimizing around it.
   - Replaces buffered `O(N × 4)` ZIP/CAS allocations with streaming `O(single-file + CD)` reassembly and lazy disk reads with TOCTOU digest checks on 128 MB edge isolates.
   - Runs executable TypeScript model checking (`tla-ts`) directly against client/Worker/CLI state transitions in addition to `everystate` TLA+ specs, catching the real `ShareSettingsApp` session-expiry privacy leak (`save()` leaves private emails/tags visible on `401`; `handleReloadLatest()` swallows `session_expired` and `stale_sign_in`).
   - Proves wire-byte reductions with real cold headless Chrome transfer counts (`Network.loadingFinished` headers + bodies), not gzip-only proxies.
2. **Rawest material**:
   - V8 `process.memoryUsage()` (`rss`, `heapUsed`, `arrayBuffers`), Chrome CDP `Network.loadingFinished` wire bytes & `PerformanceObserver` `layout-shift` entries, `esbuild --metafile` per-module byte attribution, `cccc 1.8.0` AST cognitive/cyclomatic complexity per function, TLC/`everystate` & `tla-ts` state graphs.
3. **Specific methods & tools**:
   - `esbuild` metafile attribution, `cccc 1.8.0`, `everystate@0.4.14` + `tla-ts` (`tla`), `playwright-core` CDP slow-3G + cache-disabled CLS harness, `scripts/mutate.mjs` (356+ mutation anchors), `bun build --compile --aot` probe.
4. **Independent external proof & falsification criteria**:
   - Core 32-nav cold wire bytes `<= 334,270 B` (`>= 50%` reduction vs `668,539 B`).
   - `CLS === 0` (0 unexpected shifts) and `overflow === 0` across all 64 cold loads and main user interactions.
   - Peak memory `>= 10x` lower on 10 MB `site_cas` ZIP assembly and 25 MB unchanged folder republish.
   - `tla-ts` reproduces the pre-fix `ShareSettingsApp` counterexample, then passes with 0 violations; `everystate` suite passes 18 TLA+ models + all negative controls.
   - `pnpm run mutate` kills 100% of anchors (0 missed).
   - Fresh cross-model `gpt-6.3-astra` (`high`) `code-review` and `mneves-security` gate verdict bound to commit tree hash.

## 2. Five-Year Retrospective Critique (What We'd Regret in 2031)

- Keeping React compat + a heavyweight UI component kit (`54 KB raw / 21.7 KB gz` for one button) for a 4-view internal Author board.
- Buffering full multi-file ZIP archives and 25 MB folders in RAM on edge isolates and CLI republishes.
- Hardcoding vendor env-var detection lists (`AGENT_ENV_VARS`) and regex prose lints instead of explicit CLI contracts and automated structural/behavioral checks.
- Coupling Homebrew distribution to a 58 MB platform-specific binary when a 30 KB source formula keeps releases fast, auditable, and portable (offering AOT as opt-in only).

## 3. Execution Phases

1. **Phase 0**: Handoff, baselines, tracking files (`init.sh`, `progress.md`, `tests.json`), this plan, and [deterministic-vs-llm-audit.md](../docs/research/deterministic-vs-llm-audit.md).
2. **Phase 1**: Force-update dependencies (`fast-check@5`, `typescript@7.1.2`, `wrangler@4.177.0`, `cf@1.4.0`, `everystate@0.4.14`, `pnpm@12.31.0`, `@cloudflare/workers-types@5.20261223.1`, `@tanstack/oracles@0.0.11`, `agent-browser@0.45.1`, `playwright-core@1.66.1`) and `Formula/htmlgate.rb` TypeScript resources.
3. **Phase 2**: `tla-ts` + `everystate` formal verification (`ShareSettingsClient`, `BoardRequest` 401 expiry, `BodyCacheLifecycle`, `CasUploadNegotiation`), fix `ShareSettingsApp` session-expiry leak, extend `docs/historical-regressions.json`.
4. **Phase 3**: Wire-byte hillclimb (`<= 334,270 B`): drop `@ui-sdk/*` & `preact/compat` -> pure `preact` + native Popover API; per-page & per-locale hashed bundles; compact boot JSON & SSR trim; minified `site/public/style.css` + `/legal.css`; 5 sequential `aiforui.dev/polish` passes.
5. **Phase 4**: Streaming `streamStoreZip` in Worker, streaming lazy-read + TOCTOU digest check in CLI, single-pass `writeZip`, optional `build:cli:aot`, warm `bench` optimization, decompose top `cccc` hotspots (max cog 134 -> `<= 30`).
6. **Phase 5**: Vitest `pure`/`worker` projects, `playwright-core` browser tests, CI speedup, `cccc <= 5` & `mneves-prune-tests`.
7. **Phase 6**: Full local gates (`check`, `bench`, `bench --cold`, `mutate`, `audit`, `gitleaks`), cross-model `code-review` & `mneves-security` gate (`gpt-6.3-astra` `high`).
8. **Phase 7**: Bump `0.9.0`, sync docs/formula/perf records, close handoff, merge `main`, tag `v0.9.0`, push, verify staging off (flagging missing `.instance/production.json` on `Mac-mini-de-Marcus`), cleanup, SIM, `self-learning-agent`, `relembra`, private Feynman report + OpenBot.

## 4. Status

In progress (Phase 0 baselines finishing).
