# Results

## 0.9.0 zero-framework UI, streaming memory, and suite speedup

[Navigation and interaction totals](raw/0.9.0.tsv) and [all 6 shift events](raw/0.9.0-shifts.tsv) cover 32 core and 32 supplemental cold navigations under `pnpm run bench --cold` and `pnpm run bench --cold --extra` in local Chrome (375 and 1280 px, cache disabled, 150 ms latency, 200,000 B/s down, 93,750 B/s up) using the frozen original `sampleShare()` fixture and post-interaction overflow checks.

| Metric | 0.8.1 baseline | 0.9.0 | Change |
| --- | ---: | ---: | ---: |
| Cold core 32 navs (`workerd 4.177` gzip) | 669,461 B | 469,461 B | -29.9% (misses `<= 334,270 B` target; est. `~376 KB` prod `br-11`) |
| Cold core w/ interactions | 693,069 B | 493,846 B | -28.7% |
| Author 8-nav received (`workerd 4.177` gzip) | 402,865 B | 201,539 B | -50.0% (`-49.97%`) |
| Author median load ms | 591 ms (0.8.0) | 794.5 ms | Local load / gzip overhead |
| Unexpected shifts / load & post-interaction overflow (64 cold navs) | 5 (pre-fix) | 0 | 0 load overflow, 0 post-interaction overflow, 0 errors (6 input-flagged shifts in raw log) |
| Worker `streamStoreZip` (100×100 KiB) heap / ArrayBuf / RSS Δ / peak RSS | 0.53 / 19.55 / 26.59 / 93.72 MiB | 1.37 / 0.59 / 8.50 / 64.44 MiB | 33.1x lower ArrayBuf Δ, 3.1x lower RSS Δ, 1.45x lower peak RSS |
| CLI `scanFolderFiles` (500×~50 KiB) heap / ArrayBuf / RSS Δ / peak RSS | 1.25 / 27.40 / 25.22 / 120.48 MiB | 2.07 / 0.01 / 2.94 / 69.00 MiB | 2,740x lower ArrayBuf Δ, 8.6x lower RSS Δ, 1.75x lower peak RSS |
| `cccc` max cognitive / `>30` count / sum | 134 / 19 / 3,630 | 30 / 0 / 3,042 | -77.6% max |
| Handwritten source LOC (excl. generated assets) | 14,703 | 13,796 | -6.2% (-907 lines) |
| Full test suite (90 files) | 202.26 s | 83.74 s / 107.66 s | 2.42x / 1.88x faster |

`wrangler@4.177.0` (`workerd@1.20261217.1`) emits looser gzip than Cloudflare edge Brotli (`+92.4 KB` across 9 measured routes relative to `br-11`), so Responses stay uncompressed for the edge to compress with Brotli. Per-locale, per-route raw bundle sizes are `shares.en.js` 29.0 KB (`pt-BR` 29.2 KB), `metrics.en.js` 29.3 KB (`pt-BR` 29.5 KB), `tokens.en.js` 24.7 KB (`pt-BR` 24.8 KB), and `settings.en.js` 16.9 KB (`pt-BR` 17.2 KB), with split CSS (`15.2–28.3 KB` raw).

Memory measurements above cover the isolated `streamStoreZip` and `scanFolderFiles` functions under `node --expose-gc` (the CLI measurement covers directory scanning and streaming SHA-256 with a static 64 KiB `HASH_BUF`, not a full end-to-end HTTP republish). The overall 32-navigation cold wire-byte target (`<= 334,270 B`) was **not** met under either `workerd 4.177` gzip (`469,461 B`) or estimated `br-11` (`~376 KB`), although Author 8-navigation received bytes dropped `-50.0%` (`-49.97%`).

Scope deviations recorded against Plan 025: (1) Author UI moved beyond `preact` to zero-framework vanilla TypeScript (saving ~93 KB over the intermediate `preact` build); (2) `fast-check` stayed at `4.11.1` because `@tanstack/oracles@0.0.11` uses `fc.asyncProperty` / `asyncDefaultReportMessage` removed in `5.x`; (3) Phase 4 capped `cccc` cognitive complexity at `<= 30` (max `30`), distinct from the Phase 5 `<= 5` filter for skipping trivial new tests.

Solo warm `pnpm run bench` on the final candidate exited `2` (inconclusive: peak 1-minute host load `12.1 / 12.9`, above the `9.0` noisy-host cutoff), with 10/13 routes under `50 ms` p95 and 3 over (`viewer gated` `65.5 ms`, `site public` `75.9 ms`, `site gated` `71.5 ms`). Earlier solo run at load `8.2 / 8.7` exited `1` (`fail`: 4/13 routes `>= 50 ms` p95: `metrics` `59.7 ms`, `viewer gated` `51.4 ms`, `viewer public` `61.0 ms`, `site gated` `84.6 ms`).

## 0.8.0 publishing and page loads

The [0.7.1 measurements](0.7.1.md) describe the browser baseline. The [historical regression inventory](../historical-regressions.json) links the fixes to the tests that exercise them.

The upload benchmark calls the CLI HTTP client (`InstanceApi.replace`) from 0.7.1 and 0.8.0 against a synthetic local server. It prepares the files and digests in memory, excluding process startup, directory traversal and hashing. The older API module uses the current connection helpers. Byte counts cover HTTP bodies. Warm timings are medians of eleven runs with 12 ms of simulated latency per response. To reproduce, run `pnpm run build:cli && node scripts/perf/cas-wire.mjs cfabaf2`.

| Site upload | Requests | Bytes sent | Bytes received | Median elapsed |
| --- | ---: | ---: | ---: | ---: |
| Four files, unchanged | 2 → 2 | 789 → 555 | 153 → 161 | 30.4 → 28.1 ms |
| 1,000 files, unchanged | 5 → 2 | 185,085 → 83,258 | 195 → 161 | 70.0 → 31.9 ms |
| 1,000 files, one changed | 6 → 3 | 185,106 → 83,279 | 367 → 270 | 86.6 → 45.3 ms |
| 1,000 new files | 1,005 → 1,002 | 205,975 → 104,148 | 173,191 → 110,050 | Unmeasured |

Availability checks pack binary digests into one batch above 250 unique files. A compatible Worker can answer with missing positions, and the CLI compresses a Site manifest when doing so saves bytes. First-time uploads still send each missing file. On the older Worker, the CLI can retry a format rejection on the read-only availability check.

## 0.8.0 browser verification

[Navigation and interaction totals](raw/0.8.0.tsv) and [all shift events](raw/0.8.0-shifts.tsv) cover 32 core and 32 supplemental loads per trial. Run `pnpm run bench --cold` and `pnpm run bench --cold --extra` in local Chrome. Both use fresh pages at 375 and 1280 px, disabled HTTP cache, 150 ms latency, 200,000 B/s down and 93,750 B/s up. HTTP counts include headers and bodies of completed requests, excluding transport framing. The two final probes ran concurrently. The timing samples are descriptive.

| Core navigations | 0.6.2 | 0.7.1 | 0.8.0 |
| --- | ---: | ---: | ---: |
| Sent and received | 1,379,566 B | 668,447 B | 668,539 B |
| Including interactions | 1,401,164 B | 692,054 B | 692,142 B |
| Median author load | 1,049 ms | 594.5 ms | 591 ms |

The [earlier traces](0.7.1.md) account for almost all of the 51.5% navigation savings since 0.6.2. The 0.8.0 core sample sent 85,406 B and received 583,133 B. The new media and upload savings are separate workloads. A first publish still pays for every new file.

In the first 0.8.0 run, trailing toolbar actions wrapped and recentered the desktop viewer title by 14.8 px. The title now aligns to the first row. A browser test reproduces partial and complete toolbars even on a fast connection. The final samples at `9ec1f2a` recorded no unexpected shifts, script errors or horizontal overflow. Chrome marked 21 movements as recent input, including 18 FAQ transitions, a Metrics sort and two result replacements on manual retry. The retry check also compares pager coordinates. These events remain in the log.

Application source measured 14,999 lines at 0.6.2, 14,574 at 0.7.1 and 14,680 at 0.8.0. Counts use line breaks in handwritten TS, TSX, CSS, JS, MJS, HTML and SQL files in `src`, `site/src` and `packages/cli/src`, excluding generated assets. The overall reduction was 2.1%. The project gained tests and evidence.

## 0.8.0 film transfer

The English and Portuguese galleries use the same assets. These figures count the full response bodies when a visitor opens the gallery and watches both films. The closed gallery made zero media requests in Chromium.

| Body | Baseline `3c5153f` | Candidate `54431a1` | Reduction |
| --- | ---: | ---: | ---: |
| Two posters | 64,266 B | 23,974 B | 62.7% |
| Two complete films | 11,641,228 B | 5,494,557 B | 52.8% |

The posters use WebP. Social cards retain their original JPEGs. The revised H.264 encodes retain the source dimensions, all 463 and 2,817 frames, and bit-identical AAC packets. Mean full-frame VMAF was 95.39 for the short film and 95.92 for the longer film. Playback started in mobile and desktop Chromium. The gallery test checks the assets served by both localized pages with `pnpm exec vitest run test/site.test.ts -t 'film gallery'`.

## Earlier baselines

Same harness as BASELINE.md (`scripts/perf/roundtrips.ts` for counters; `scripts/perf/edge.mjs` for live timings).

## v0.2.0 Hillclimb optimization pass (2026-11-29 / 2026-11-30)

Baseline `9333b5c` (v0.1.26) vs `0.2.0` (`6d5b9ee`) on the same seeded SQLite/R2 harness (`test/roundtrips.test.ts` + frozen CPU/wire-bytes harness):

| metric | v0.1.26 baseline | v0.2.0 | delta |
|---|---|---|---|
| D1 waves (16 baseline routes) | 31 | **21** | **-32.3%** (-10 sequential waves; ~176 ms saved per eliminated wave from Brazil) |
| D1 calls (16 baseline routes) | 32 | **21** | **-34.4%** (every `GET` route = 1 wave / 1 call; `PATCH`/`visibility` = 2; `POST`/`PUT` = 3) |
| New `GET /s/<slug>/pdf`, `GET /p/<slug>/pdf` (pages & sites) | — | **1 wave / 1 call** | Meets 1-wave ceiling |
| Instance wire bytes (7 pages, raw / Brotli) | 241,114 B / 41,215 B | **213,020 B / 35,473 B** | **-11.7% raw / -13.9% Brotli** (includes new Export PDF header link) |
| Landing `style.css` (raw / Brotli) | 19,010 B / 4,537 B | **14,878 B / 3,557 B** | **-21.7% raw / -21.6% Brotli** |
| `readConfig` x2000 (p50 / p95) | 28.34 ms / 612.97 ms | **0.07–0.15 ms / 0.20–0.22 ms** | **189x–405x faster** |
| `readSite` 50-file stored x10 / deflate x5 (p50, quiet pass) | 3,860.6 ms / 2,348.1 ms | **550.8 ms / 218.1 ms** | **7.0x / 10.8x faster** |
| `viewerPage` x500 (p50, quiet pass) | 5.31 ms | **1.75 ms** | **3.0x faster** |
| Formal verification (`verify:model --replay-bugs`) | >240 s (2 JS models) | **3.63 s CPU** (5 TLA+ models, 25 replays) | **>65x faster** with 2.5x model coverage |
| Single pure-unit mutation wall time | 184.18 s | **24.58 s** | **-86.7% wall (7.5x faster)** |

## D1 round trips on the critical path (counter, local, valid locally)

Baseline `97823b7` vs candidate `974b3e6` (W1–W3), same seeded database, 20 ms simulated per call. Budget = the
ceiling in `budgets.json`, enforced by `test/roundtrips.test.ts`.

| route | before | after | budget | status | est. saving from Brazil (waves × 176 ms) |
|---|---|---|---|---|---|
| GET / (Author home) | 2 | 1 | 1 | pass | ≈ 176 ms |
| GET /metrics | 2 | 1 | 1 | pass | ≈ 176 ms |
| GET /tokens | 1 | 1 | 1 | pass | — |
| GET /s/<slug>, /p/<slug> (pages and bodies) | 1 | 1 | 1 | pass | — |
| GET /api/shares (list) | 4 | 2 | 2 | pass | ≈ 350 ms |
| GET /api/shares/<slug> | 3 | 2 | 2 | pass | ≈ 176 ms |
| GET /api/shares/<slug>/versions | 4 | 2 | 2 | pass | ≈ 350 ms |
| POST /api/shares (publish) | 5 | 4 | 4 | pass | ≈ 176 ms |
| PUT /api/shares/<slug> (Version) | 6 | 5 | 5 | pass | ≈ 176 ms |
| PATCH /api/shares/<slug> | 5 | 4 | 4 | pass | ≈ 176 ms |
| POST /api/shares/<slug>/visibility | 5 | 4 | 4 | pass | ≈ 176 ms |

The saving column is an estimate (counter × the route-level estimate in BASELINE.md), not a measurement. The live
measurement of an authenticated route needs a token or the owner's sign-in and a deployed candidate (both pending).

Statements and indexes on every success path are the same as before (`docs/perf/raw/d1-roundtrips.md`, plans
unchanged): rows read and written per request are unchanged, except a versions request for a missing Share, which
now also runs the (indexed) versions read.

## Live edge (L2)

| group | metric | before | after | budget | status |
|---|---|---|---|---|---|
| Landing, cached assets (GIG) | warm TTFB p50 | 43–45 ms | unchanged (no landing change) | ≤ 50 ms | pass |
| Landing, HTML pages (GIG) | warm TTFB p50 | 45–60 ms | unchanged | ≤ 50 ms | **fail on `/`, `/privacidade/`, `/en/`**: floor is a 33 ms RTT plus edge time; no change in this pass reaches it (W4 rejected) |
| Instance `/api/onboard`, `/p/<missing>` | warm TTFB p50 | 43 / 219 ms | pending deploy | ≤ baseline + noise | deferred: deploy blocked (no `.instance/production.json` on this machine) |
| Instance authenticated routes | TTFB | not measurable from here | — | counter ceilings | counter: pass; live: blocked (token or sign-in) |

## Field (L4)

Deferred: no RUM (both CSPs block the beacon) and no CrUX data for this origin.

## Cost

No usage data was readable with this session's token (OWNER-QUERIES.md). No saving is claimed: W1–W3 cut waiting,
not work. Expected effect on the bill: none measurable.
