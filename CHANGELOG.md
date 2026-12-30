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

## [0.8.1] - 2026-12-18

### Fixed

- Author boards clear cached and visible data when a request signals session expiry and offer a fresh sign-in. Temporary failures still retry once.
- The [operator guide](docs/operator.md#publish-a-site-from-cloudflare-artifacts) explains automated publishing from Cloudflare Artifacts.

## [0.8.0] - 2026-12-14

### Changed

- Directory uploads negotiate a compact hash check and compressed manifest. Republishing 1,000 unchanged files used two requests and 83,258 request-body bytes, down from five and 185,085. Older Instances retain JSON and ZIP support. See the [measurements](docs/perf/RESULTS.md).
- The bilingual gallery uses WebP posters and smaller H.264 films. Both films together transfer 5.49 MB, down from 11.64 MB, with the original audio and frame counts.
- Release validation caches the pnpm store and browser separately, pins Node 26.15.0 and keeps four mutation shards alongside the checks job.

### Fixed

- The viewer title stays on the first row when late toolbar actions wrap onto another line.
- Remote storage inventory reads the pagination metadata emitted by `cf` and refuses incomplete or cyclic listings.
- ZIP verification and compressed manifest decoding feed the decoder at most 1 KiB per write so the consumer can stop processing as it counts output.

### Added

- The Worker uses the API write state machine directly. A new inventory model and three additional negative controls bring the bounded checks to 15 models and 66 controls.
- The [regression inventory](docs/historical-regressions.json) links historical corrections to properties, targeted tests and explicit exclusions.

## [0.7.1] - 2026-12-12

### Changed

- Shares, Metrics and Tokens now render the Worker’s page directly. One typed table handles grouping, resizing and column visibility. Native checkboxes and radio buttons replace custom controls for simple choices. UI SDK still supplies inputs, fields, buttons and pagination.
- Boards reuse the embedded response, cancel superseded reads, retry a failed request once and keep the last successful page visible. Settings reloads now require an explicit action so a reconnect cannot overwrite edits. Both pages drop the query runtime and the boards drop the table runtime.
- See the [measurements and shift log](docs/perf/0.7.1.md) for the slow-network comparison with 0.6.2 and 0.7.0.

### Fixed

- Single-page print exports with tables now let supporting browsers wait for all rows before painting, preventing columns from shifting as wider data arrives. Raw downloads and author styles are unchanged.
- A failed board refresh offers Retry in the status line without moving the pager. Streamed erase responses keep the visibility badge in place. The viewer reserves toolbar space before the last actions arrive.

### Added

- A bounded request model checks stale replies and retry outcomes. Generated queries exercise the browser and Worker together with 128 cases. A browser regression test covers superseded searches.

## [0.7.0] - 2026-12-12

### Changed

- Author boards and settings now use Preact compat with UI SDK and TanStack. Shared mounting code keeps the server-rendered fallback and separate, content-hashed bundles. No data migration is required.
- Pagination now precedes the results so it stays reachable while a search changes the row count. Settings keeps the save confirmation beside the button, lists tags below the input, and reserves room for validation feedback and counters.
- Upgraded the runtime and development dependencies, including pnpm 12.29.0, Vitest 5, Wrangler 4.173.1, UI SDK beta.25 and Everystate 0.4.9. Updated the Homebrew compiler resources to match Node 26 declarations.
- Parallel integration tests use separate Workers and stores. Four balanced mutation jobs run alongside the checks job.

### Added

- A local slow-network Chrome probe measures request and response sizes, navigation timing, overflow and layout shifts at two widths. Run `pnpm run bench --cold`.
- The conditional asset delivery model covers GET, HEAD and cache validators. The verifier runs 13 bounded TLA+ models and 60 negative controls. See [coverage and limits](docs/model-coverage.md).

## [0.6.2] - 2026-12-11

### Fixed

- Author controls now switch foreground and background together when the system theme changes. This prevents a brief loss of contrast on Metrics and Tokens while preserving border and press animations.
- The example Shares table now fits the publish panel at 320 px and when the Updated column returns at 481 px. Compact spacing preserves the existing columns and font sizes. Browser tests check the command, tables and reader frames in both languages across 13 viewport widths.

## [0.6.1] - 2026-12-11

### Changed

- **Public landing redesign for what v0.6.0 ships (`site/public/index.html`, `site/public/en/index.html`, `site/public/style.css`, `plans/023-landing-redesign.md`):** the hero board mirrors the real Shares board columns (Status, Share, Version, 30 days, Updated, By). There are new `agent` (CLI verb and flag table) and `reader` (static sign-in and Viewer frame, no fake controls) sections, a six-item `what-you-get` grid, two new FAQ entries (token attenuation; clone, diff, `bodyCache` and `contentDomain`), and the film moved above the FAQ. Install now puts Homebrew first; the from-the-repository npm path became a note, matching the README. Title and social strings were refreshed. Both languages keep full parity. The page still ships with zero script, no `<img>`, no web fonts, and the 19 shared design tokens untouched.

### Added

- **Landing gates (`scripts/lint.mjs`, `test/lint.test.ts`, `test/reviewer-landing.test.ts`, `test/site.test.ts`):** added `checkLandingBytes`, with owner-approved ceilings (D1) of 18,000 B raw and 6,000 B gzip-9 per HTML page and 20,000 B raw for `style.css`, plus a raw-only and a gzip-only negative test. Every `htmlgate` verb, `tokens` subcommand and `--flag` the pages show must now exist in `packages/cli/src/bin.ts`. The landing `<title>` is pinned. A browser check now requires every `.board`, `.verbs` and `.frame` to fit its column at 768, 1024, 1100, 1280 and 1440 px.

### Fixed

- **Hero board overflow:** the six-column hero board spilled up to 116 px out of its column in the two-column hero (1024 to 1440 px). From 64rem the cells are narrower, and "By" and "30 days" are hidden below 80rem and 70rem.
- **Claims corrected against the code:**
  - `htmlgate diff` lists the files that changed between two Versions of a site published from a folder: content-addressed only, and the API answers `400 version_not_cas` otherwise. It does not compare single pages.
  - `htmlgate clone` is zero-copy only for CAS sites; a page body is copied.
  - `htmlgate public` also opens later Versions while the Share stays public.
  - `tokens attenuate` needs a delegatable `hgcap1d` token.
  - `update` creates a Version only with `--file`.
  - Export PDF opens the browser print dialog.
  - The 30-day expiry is a default.
  - The README `clone`/`diff` examples were corrected to match.

## [0.6.0] - 2026-12-10

### Added

- **Scoped API tokens & offline-attenuatable Ed25519 capabilities (`migrations/0013_token_scopes.sql`, `src/capability.ts`, `src/store.ts`, `src/api.ts`, `src/index.ts`, `src/pages.ts`, `src/ui/`, `scripts/token.mjs`, `packages/cli/src/capability.ts`, `formal/tla/TokenScopeEnforcement.tla`):** added server-enforced token roles (`full`, `publisher`, `slug_writer`), TTLs (`expires_at`), `max_expiry_days` ceilings, `allow_public_write` commit-time enforcement, `created_by_token_id` attribution, `last_used_at` tracking, `404` anti-probing on out-of-scope and slug-pinned requests, Ed25519 delegatable/PoP/sealed capability chains (`hgcap1d`/`hgcap1p`/`hgcap1b`) with anti-truncation verification and instant D1 root revocation, CLI `tokens attenuate`, WCAG 2.5.8 `>= 24px` scope controls, and formal TLA+ verification + bug replays (7 invariants including `NoPublisherBypassViaSlugWriter` and `NoCrossSlugAccess`).
- **Author-scoped R2 CAS, per-scope upload grants, named-key upsert, `ETag`/`If-Match`, raw `text/html`, and inventory (`migrations/0014_cas_and_publish_keys.sql`, `migrations/0015_cas_blob_grants.sql`, `src/store.ts`, `src/api.ts`, `src/zip.ts`, `src/ids.ts`, `src/index.ts`, `packages/cli/`, `scripts/storage-inventory.mjs`, `formal/tla/CasBlobLifecycle.tla`):** added SHA-256 content-addressed site uploads (`POST /api/shares/blobs/check`, `PUT /api/shares/blobs/:sha256`, `site_cas` manifests), per-scope `blob_grants` proof-of-possession isolation, CLI default folder delta sync (`--zip` opt-out, 250-hash check batching, bounded `429 Retry-After` retries), zero-copy gated `POST /api/shares/:slug/clone` (`htmlgate clone`), 1-query `GET /api/shares/:slug/diff` (`htmlgate diff`, counting MIME changes), atomic `PUT /api/shares/by-key/:key` (`--key`), optimistic concurrency strong `ETag` `"<slug>-v<n>"` / `If-Match` `412` (`--if-match`), optional `provenance` (`--provenance`), bounded raw `Content-Type: text/html` (`X-Htmlgate-Meta`) default CLI publish, read-only `pnpm run storage:inventory`, and `CasBlobLifecycle.tla` verification.
- **Opt-in `BodyCache`, creation-time placement hints, and cookie-free `contentDomain` (`src/index.ts`, `src/cache.ts`, `src/config.ts`, `src/pages.ts`, `src/api.ts`, `src/ui-api.ts`, `src/store.ts`, `scripts/setup.mjs`):** added named `BodyCache` `WorkerEntrypoint` (`Cache-Tag: share-<slug>`, `ctx.cache.purge` via RPC `purgeShare` on erase/expiry/updates/settings, gateway D1-first `0 ms` auth before internal `ctx.exports.BodyCache` fetch), `d1Location`, `r2Location`, `r2Jurisdiction` (preserved in `revoke-all`), explicit `"sam"` rejection (`enam` suggestion), and optional cookie-free `contentDomain` serving `/f/*`, `/p/*`, and `/c/<ticket>/raw` inside opaque-sandboxed Viewer iframes while preserving Access IdPs, policies, and MFA on setup updates.

### Changed

- **Author UI & landing modernization (`src/pages.ts`, `src/ui/`, `site/public/`):** modernized v0.6.0 public landing copy with symmetric EN/PT parity and `<1 KB` CSS/HTML byte growth, added `viewport-fit=cover` + `env(safe-area-inset-*)` + `scroll-padding-top`, gated hover styles to `@media (hover: hover) and (pointer: fine)` with `>= 44px` coarse-pointer targets and `>= 16px` mobile inputs, fixed flex/grid tag-chip overflow and table-column truncation, matched SSR/hydrated table geometry for `CLS=0`, and unified reduced-motion `cubic-bezier(0.23, 1, 0.32, 1)` (`<= 200ms`) motion with origin-aware popovers and tactile `:active` scale feedback.

### Fixed

- **CLI installer large-archive pipe extraction (`scripts/cli-install.mjs`):** extract verified source tarballs via a temporary staging archive file instead of `stdin`, avoiding `spawnSync /usr/bin/tar EPIPE` once archives exceed the 64 KiB OS pipe buffer.
- **Cross-model review & formal hardening:** blocked unauthenticated/delegatable `hgcap1d.` bearer attempts over HTTP, domain-separated scoped/expiring/restricted ordinary token digests (`scoped:` prefix preventing pre-0.6 downgrade exposure), replaced `/tokens` Public-write checkbox with explicit `auto`/`1`/`0` selector and enforced `allow_public_write` at commit time on `PATCH /api/shares/:slug` and `PATCH /api/shares/:slug/settings`, gated `putBlob` grants strictly inside the HTTP-layer delegated expiry window, preserved raw UTF-8 BOM bytes on cloned pages, added direct R2 fallback if `BodyCache.fetch` rejects, rejected `cli publish --if-match` without `--slug` or `--key`, enforced `ownerTokenOnly` monotonicity from `publisher` into attenuated `slug_writer` chains, eliminated cross-scope `by-key` precondition probing (`403` before `If-Match`), and verified all `356/356` mutation anchors + `12/12` TLA+ models + `56/56` bug replays + `223/223` oracles.

## [0.5.4] - 2026-12-10

### Added

- **Instance expiry ceiling and private default (`src/config.ts`, `src/api.ts`, `src/store.ts`, `scripts/setup.mjs`, `test/instance-policy.test.ts`):** `maxExpiryDays` caps every Share's expiry (legacy expiries clamp on the next write; blank policy variables fail closed) and `defaultVisibility: "private"` makes new Shares Author-only. Deployed 2026-12-09 ahead of this tag.

### Fixed

- **The viewer passes the reader's colour scheme to the Share (`src/pages.ts`, `test/browser.test.ts`):** the frame no longer forces `color-scheme: light`, which made every framed Share's `prefers-color-scheme` report light under a dark system. The frame inherits the viewer's `light dark` and paints `Canvas` behind the Share, so a Share renders as it does when opened on its own.

## [0.5.3] - 2026-12-08

### Changed

- **Public landing & privacy cleanup (`site/public/`, `site/public/style.css`, `test/site.test.ts`, `test/reviewer-landing.test.ts`):** removed the owner-only `Entrar` / `Sign in` navigation link, footer link, and obsolete FAQ entries across all four public HTML pages while preserving the unlisted `/app` 302 redirect, LGPD instance disclosure, and all 19 synced design tokens; added standing absence guards.
- **Author UI bundle split, load CLS elimination, and caching (`src/ui/`, `scripts/build-ui.mjs`, `src/pages.ts`, `src/index.ts`, `src/http.ts`):** split Author scripts/styles into `boards` (`/`, `/metrics`, `/tokens`) and `settings` (`/shares/:slug/settings`), aligned SSR shell placeholders and numeric formatting (`tabular-nums`, stable `Reset` control, offscreen-only `content-visibility: auto`) to eliminate load CLS, deduplicated shared `BoardView`/`TagFilterBar`/`board-utils` components, replaced heavy popup bundles with accessible portaled `PopupPrimitives` (`preventScroll`, hidden-input filtering via `getTabbables`, boundary `Tab`/`Shift+Tab` focus restoration), and added RFC 9110 §13.1.2 quote-aware `If-None-Match` (`304`) and `HEAD` asset handling.
- **Handler simplification & CI/mutation pipeline (`scripts/mutate.mjs`, `.github/workflows/release-validation.yml`, `src/api.ts`, `src/index.ts`, `scripts/{setup,token,cli-install}.mjs`):** replaced round-robin mutation sharding with deterministic LPT bin-packing across 6 shards (capped at `matched.length` for arbitrary shard counts), added `.scratch/ci-tools` workflow caching, `--prefer-offline`, and macOS `-maxdepth 6` browser cache detection, concurrentized `test/reviewer-release-tools.test.ts`, simplified high-complexity request/CLI setup helpers, and pruned four redundant/obsolete tests.

### Fixed

- **Dark-mode live theme-switch contrast flash (`src/pages.ts`, `src/ui/app.css`):** scoped `background-color` transitions to theme-invariant primary buttons and removed `background-color` transition on `.hg-mode-card` so toggling `prefers-color-scheme: dark` passes WCAG 2.2 AA contrast cleanly in `test/ui-app.test.ts`.
- **28-point security hardening & formal verification (`docs/security/AUDIT_REPORT.md`, `src/state-machines.ts`, `formal/tla/ShareSettingsConcurrency.{tla,cfg}`, `src/index.ts`, `src/store.ts`, `src/ui-api.ts`, `src/share-settings.ts`, `src/access.ts`, `test/security-28point.test.ts`, `scripts/mutate.mjs`):** remediated `A4-01` (`TICKET_FILE` `{40,1536}` cap alignment for multi-byte UTF-8 tickets), `A4-02` (`paginationBounds()` SQLite limit/offset clamping), `A4-03` (`Number.isSafeInteger()` enforcement on `expectedRevision`), and `A4-04` (`Number.isFinite()` checks on `iat`/`signedInAt`); added the 10th formal TLA+ model (`ShareSettingsConcurrency`, 25,912 distinct states, 6/6 bug replays -> 46/46 total), `fast-check` property regressions, and 6 new mutation anchors (323 total).

## [0.5.2] - 2026-12-05

### Added

- **Executable repository invariant lints (`scripts/lint.mjs`, `test/lint.test.ts`):** added 9 automated checks replacing unstructured prose rules and recurring failure modes — `no-unicode-email-fold` (strict ASCII `[A-Z]` arrow folding across `src/access.ts`, `src/config.ts`, `src/ui/components/EmailInput.tsx`, and `scripts/setup.mjs`), `no-unsafe-inline-csp`, `no-allow-modals-outside-pdf` (including `PRINT_HEADERS` call-site restriction), `no-css-url-or-font-face` (string-aware linear CSS scanner with CSS Syntax 3 escape decoding across all shipped stylesheets), `design-tokens-in-sync` (verifying 19 shared `:root` tokens + `--focus`/`--accent` parity between `src/pages.ts` and `site/public/style.css`), `ci-and-hygiene-invariants` (`.nvmrc` ↔ `engines.node`, per-job `pnpm@` install pin, and fail-closed `git check-ignore`/`git ls-files` secret exclusions), `no-unlocalized-tofixed` (enforcing `Intl.NumberFormat` in `src/ui/`), `no-unfocusable-scroll-region` (requiring `tabIndex={0}` on `overflow-x: auto|scroll` containers in `src/ui/components/`), and `no-broken-local-doc-links` (validating relative Markdown paths, reference links, and `#anchor` headings); extended AST walking to `.tsx` files and added `UI_STRINGS` key-symmetry checks.

### Changed

- **Pruned agent-facing prose (`AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `test/share-term.test.ts`):** shrank `AGENTS.md` from 14,479 B to 763 B and removed 7 unopened/drifted internal agent docs and skills (`.claude/skills/store-lifecycle-verification/SKILL.md`, `DESIGN.md`, `GLOSSARY.md`, `PRODUCT.md`, `progress.md`, `formal/AUDIENCE.md`, `docs/agents/issue-tracker.md`) after a 9-replicate blinded ablation showed minimal root instructions matched full docs with 0/9 doc/skill opens. Updated links in `README.md`, `CONTRIBUTING.md`, and `SECURITY.md` to point directly to executable checks.

## [0.5.1] - 2026-12-04

### Added

- **Redesigned Metrics (`/metrics`) and Tokens (`/tokens`) boards (`src/ui/components/MetricsBoardApp.tsx`, `src/ui/components/TokensBoardApp.tsx`, `src/ui-api.ts`, `src/store.ts`, `src/pages.ts`):** brought full `@tanstack/react-table` v9 + `@tanstack/react-query` v5 + `@ui-sdk/react` parity to both Author management screens, including pagination (10/25/50/100), live search, access/status filters, multi-select tag filters & clickable row tag pills on Metrics, collapsible grouping (Access, Primary tag, 30-day activity on Metrics; Status on Tokens), sorting (adding `views_total` to `Store.uiSharesPage`), column visibility toggles, pointer/keyboard column resizing, and an accessible `@ui-sdk/react/popover` revoke confirmation submitting the hardened `POST /tokens/:id/revoke` route.
- **Single-wave Tokens UI API (`GET /ui/api/tokens`, `Store.uiTokensPage`):** added Author-only paginated/filtered token listing in 1 D1 wave (`docs/perf/budgets.json`), excluding token `digest` and plaintext secrets.
- **Zero-script guard on minted tokens (`src/pages.ts`, `scripts/mutate.mjs`):** `GET /metrics` and `GET /tokens` opt in explicitly to the Author UI bundle only when items exist, while `POST /tokens` (newly minted plaintext `hg_...` token or security errors) remains strictly zero-script (`default-src 'none'`), enforced by a new mutation control (317 unique anchors).

## [0.5.0] - 2026-12-04

### Added

- **Redesigned Author Shares board (`src/ui/`, `src/ui-api.ts`, `src/pages.ts`, `src/store.ts`):** upgraded `https://app.htmlgate.com/` (Author home) with `@tanstack/react-table` v9, `@tanstack/react-query` v5, and `@ui-sdk/react` under strict same-origin CSP (`script-src 'self'`, Constructable Stylesheets with zero `unsafe-inline`). Supports pagination (10/25/50/100 rows), live text search, visibility filter, multi-select tag filter and clickable row tag pills, grouping by Access, Primary Tag, or Published by (with collapsible group headers and counts), sorting, column visibility toggles, and pointer/keyboard column resizing with double-click/`Home` reset.
- **Easy Tags and Recipient Emails inputs on Share settings (`/shares/<slug>/settings`):** replaced raw JSON and line-by-line textareas with accessible `@ui-sdk/react` chip/tag and email inputs supporting comma/Enter/paste entry, autocomplete suggestions from existing Instance tags, inline validation, duplicate normalization, and JSON paste fallback while preserving full SSR form fallback.
- **Author UI JSON API (`src/ui-api.ts`, `docs/perf/budgets.json`):** added `GET /ui/api/shares`, `GET /ui/api/shares/:slug/settings`, and `PATCH /ui/api/shares/:slug/settings`, each budgeted to 1 D1 wave, gated strictly to the signed-in Author on the management audience, fenced against `revocations(at)` (`NOT_REVOKED_SINCE`) and `sameOrigin` Fetch Metadata/Origin checks, with 3 new mutation controls (`scripts/mutate.mjs`, 315 unique anchors).
- **Version and release date display (`src/version.ts`, `scripts/sync-version.mjs`, `src/pages.ts`, `site/`):** synchronized `RELEASE_DATE` alongside `VERSION` across Instance footers, viewer bar, not-found plate, and all landing pages (`0.5.0 · 2026-12-04`).
- **Deterministic UI bundle build (`scripts/build-ui.mjs`, `tsconfig.ui.json`):** added `pnpm run build:ui` (and `--check` in `pnpm run check` and `release-validation.yml`) generating content-hashed immutable `/assets/app.<hash>.{js,css}` bundles served strictly to authenticated Authors. Viewer (`/s/*`, `/p/*`), Not-Found, Tokens, Metrics, Viewer Home, and the landing remain 100% zero-script.

- **Oracle test suite (`@tanstack/oracles`, `vitest.oracle.config.ts`, `test/*.oracle.ts`):** added 3 executable oracle suites covering signed site tickets & HTTP boundaries (`test/ticket-http.oracle.ts`), site ZIP validation & path resolution (`test/zip-site.oracle.ts`), and Share settings, audience lifecycle, & board queries (`test/store-settings.oracle.ts`), plus `pnpm run test:oracles`.

### Fixed

- **Two-session settings conflict protection (`src/store.ts`, `src/ui-api.ts`, `src/share-settings.ts`, `src/ui/components/ShareSettingsApp.tsx`):** the React editor sends only changed fields and attaches `expectedRevision` on access changes; `Store.updateSettingsAtomic()` enforces `changed_at = ?` atomically in a single 1-wave D1 batch (returning `409 conflict` on concurrent edits and `403`/`404` in 1 wave), disables controls while saving, preserves dirty drafts on background refetch, and preserves null-prototype tag maps (`structuralSharing: false`).
- **Oracle-discovered defects fixed (`src/ticket.ts`, `src/zip.ts`, `src/store.ts`, `src/api.ts`, `src/share-settings.ts`, `src/http.ts`):**
  - Raised `SEALED` ticket regex cap (`1024 -> 1536`) so valid multi-byte UTF-8 recipient emails up to 254 chars round-trip cleanly, and rejected non-positive ticket expiry (`exp <= 0`).
  - Rejected unreferenced gap bytes between ZIP entries or before the central directory, rejected colliding regular-file and directory paths (`foo` + `foo/bar.txt`), and applied the 512-byte path limit after stripping a single wrapper top-level folder.
  - Replaced raw JSON `LIKE` search in `Store.uiSharesPage` with decoded `json_each(d.tags)` matching (eliminating `{}`/`:` false positives and `\"`/`\\` false negatives), clamped `page <= 0` to `1`, and kept `updated_at` unchanged on visibility-only `updateSettings` edits to match `setPublic` and `DESIGN.md`.
  - Rejected Unicode `Cc`/`Cf` Bidi/C1 controls in recipient emails and undefined-only payloads in `parseSettings`, enforced `checkJsonShape()` in `readShareSettingsForm`, and classified leading-dot filenames (`.html`) as `application/octet-stream` in `contentTypeFor`.
- **Board filter bounds (`src/ui/components/SharesBoardApp.tsx`):** enforced 200-char search cap and 10-tag filter cap in the UI, retained last successful results alongside an explicit alert on refresh errors, and clamped pagination when filtered results shrink.
- **320 px header overflow (`src/pages.ts`):** tightened top-bar nav wrapping below `24rem` and added `minmax(0, 1fr)` layout bounds so every Instance page maintains 0 px horizontal scroll at 320 px width.

## [0.4.0] - 2026-12-03

- Set a Share to Author-only, restrict it to a list of signed-in email addresses, keep its Instance Allowlist, or publish it. A custom-domain Instance can enable guest sign-in for recipients outside the Instance Allowlist.
- Read or edit a Share's visibility, recipients and existing key/value Tags with `htmlgate settings`.
- Verify audience changes, ticket reads and legacy unpublishing in the bounded `AudienceLifecycle` model.
- Show the publish command alongside the introduction on desktop. Readers can open the videos on demand in both languages.
- Limit CLI folder scans to 4,096 entries and validate directory path length before descent.
- Check for workspace dependency policy changes before deploying. Clarify how expiration and erasure affect HTML retained from older D1 installations.
- Use losslessly compressed landing posters and the patched Miniflare WebSocket dependency.

## [0.3.0] - 2026-12-01

### Performance

- **D1 covering & quota expression indexes (`migrations/0011_perf_indexes.sql`):** added 7 targeted indexes (`idx_trash_due_at`, `idx_tokens_author_created`, `idx_shares_author_created`, `idx_shares_author_updated_slug`, `idx_shares_author_counts`, `idx_versions_cost`, `idx_trash_cost`), eliminating all temp B-trees and full table scans on `trash`, `tokens`, `shares`, and `ROOM` quota sums (verified via `EXPLAIN QUERY PLAN`; `listShares(created_at)` p50 -86%, `putBody(ROOM)` p50 -47%, `recentSharesWithViews(500)` p50 -46% on seeded 500-share / 1,500-version / 200-trash dataset).
- **D1 round-trip batching across previously unbudgeted routes (`src/store.ts`, `src/api.ts`, `src/index.ts`):** cut `GET /api/shares/:slug/versions/:n` from 3 -> 1 D1 wave, `GET /api/shares/:slug/versions/:n/zip` (page 404) from 3 D1 / 1 R2 -> 1 D1 / 0 R2, `POST /erase` step 1 from 3 -> 1 D1 wave and step 2 from 7 -> 3 D1 waves (2 critical + 1 background), `POST /tokens/:id/revoke` from 2 -> 1 D1 wave, `POST /tokens` from 2 -> 1 D1 wave, and `GET /?erased=<slug>` from 2 -> 1 D1 wave. Replaced `json_each(v.files)` with bound `json_extract(v.files, ?2)` in `Store.siteFile` (with `json_each` fallback for `"`/`\` paths) to avoid virtual-table overhead (15%–52% faster in isolated SQLite A/B probes).
- **Per-page CSS slicing & landing optimizations (`src/pages.ts`, `site/public/{,en/}index.html`, `site/src/worker.ts`):** sliced Instance stylesheets into 7 per-page pre-minified bundles with cached per-bundle SHA-256 CSP hashes, cutting combined Instance page bytes by **-37.6% raw** (`206,754 B -> 129,080 B`) and **-43.7% Brotli** (`34,814 B -> 19,614 B`) with pixel/layout parity and 0 WCAG 2.2 AA axe violations; added `loading="lazy"` to below-the-fold landing videos and cached `SITE_ORIGIN`/`HEADER_ENTRIES` in the landing Worker.
- **Parallel 6-shard mutation gate & selective test setup (`scripts/mutate.mjs`, `.github/workflows/release-validation.yml`, `test/global-setup.ts`, `test/helpers.ts`):** added disjoint round-robin `--shard <index>/<total>` partitioning (failing closed on invalid or empty shards) and parallelized `release-validation.yml` across `checks` + 6 concurrent `mutate` shards + a canonical `validate` aggregator; skipped unnecessary CLI build / `wrangler dev` boot for single-suite runs (-69% single-mutation wall time).

### Formal Verification & Testing

- **Explicit state machines & 3 new TLA+ models (`src/state-machines.ts`, `formal/tla/*.tla`, `formal/verify.ts`, `test/formal-verification.test.ts`):** extracted explicit transition tables (`ApiWriteLifecycle`, `ZipInflateBatch`, `EraseSweepLifecycle`, `EraseWorkflow`), wired `ZipInflateBatch` in `src/zip.ts` and `decideEraseShareOutcome` in `src/store.ts`, and expanded `everystate` verification to **8 TLA+ models** (179,592 distinct states, 0 invariant violations, **36/36 bug replays caught**) with AST conformance checks covering `ctx.waitUntil(store.emptyTrash())` and `eraseBodies` deletion ordering.
- **Extended historical bug-to-property test suite (`test/bug-properties-extended.test.ts`):** added 9 deterministic seeded property suites covering PDF head-scan/XLink scrubbing, `checkJsonShape`, IPv6 `/64` + IPv4-mapped `network`, CLI URL/ReDoS safety, `dueNow`/`emptyTrash` CAS nonce races, fail-closed `handleApi` write recheck (H2-1), `setup.mjs` validation/redirects, landing `www.` redirect/header invariants, and CLI redaction/table caps.

### Refactoring & Simplification

- **Codebase simplification (`src/http.ts`, `src/ids.ts`, `src/ticket.ts`, `src/access.ts`, `packages/cli/src/*`, `scripts/*`):** unified `concatChunks`, hex encoding, private atomic file writes, CLI exit-code map (`packages/cli/src/errors.ts` cyclomatic complexity 38 -> 3), and API response/command helpers; pruned dead internal exports.

### Security & Reliability

- **Audit remediations (`docs/security/AUDIT_REPORT.md`):** sanitized rejected URLs out of `scripts/perf/edge.mjs` error messages (A3-01), rejected embedded userinfo in `scripts/setup.mjs` `isGateRedirect()` (A3-02), bounded `scheduled()` erase-sweep pass to 1 explicit batch of 10 so hourly cleanup stays within Workers Free's 50-query cap (A3-03), enforced tag-independent CLI archive parity in `mode=candidate` CI (A3-04), updated `docs/privacy.md` data inventory, and raised verified mutation controls to **301 anchors**.

## [0.2.0] - 2026-11-30

### Added

- **Header HTML-to-PDF export (`src/index.ts`, `src/pages.ts`, `src/http.ts`):** every Share viewer header now includes an **Export PDF** (`Exportar PDF` in `pt-BR`) link pointing to `GET /s/<slug>/pdf?v=<n>` or `GET /p/<slug>/pdf?v=<n>`. Works for single HTML pages and multi-file sites, Gated and Public Shares, and current or older retained Versions, with zero JavaScript on the viewer page (`default-src 'none'`), opaque `sandbox` isolation (`allow-modals` granted only on `/pdf`, `frame-ancestors 'none'`, `referrer-policy: no-referrer`), ASCII-safe print stylesheet and auto-`window.print()` injection, and 1 D1 round trip for both page and site PDFs. Site PDFs are served directly at `/(s|p)/<slug>/pdf` with a temporary `<base data-htmlgate-base>` (2-minute ticket for Gated sites) removed before `window.print()` along with any resolved `/f/` anchor links so no bearer ticket enters the top-level URL, browser history, or PDF footer/link annotations.
- **Explicit TLA+ formal verification via `everystate` (`formal/tla/*.tla`, `formal/verify.ts`):** replaced the 688-line custom JS BFS (`formal/store-lifecycle.model.ts`) with 5 TLA+ models (`StoreLifecycle`, `RevokeAllContainment`, `TicketAccess`, `SetupOwnership`, `ViewerExport`) checked by pinned `everystate@0.4.3`, exploring 120,562 distinct states across all 5 models and catching all 25 historical and audit bug replays in ~3.6s CPU alongside strengthened AST code-to-model conformance checks.
- **Property-based regression suite (`test/bug-properties.test.ts`):** deterministic generative property tests covering every historical bug class fixed in htmlgate (ASCII-only email folding & Unicode confusables, ZIP round-trip/corruption/traversal/macOS metadata, `siteRequestPath`, AES-GCM tickets & canonical base64url, chunked `readCapped`/`readCappedBytes`, CLI URL/token/expiry/prototype-pollution validators, HTML escaping & CSP style hash invariants, and 120-step randomized SQLite Store sequences with live token revocation and `revoke-all` fencing).

### Performance

- **D1 round trips cut from 31 waves / 32 calls to 21 waves / 21 calls (-32.3% waves, -34.4% calls) across the 16 baseline routes (`src/store.ts`, `src/api.ts`, `docs/perf/budgets.json`):** every `GET` route (`shares`, `shares/:slug`, `shares/:slug/versions`, `tokens`, and new `/pdf`) now runs in 1 D1 wave / 1 authenticated batch (`AUTH_DIGEST`); `PATCH` and `POST /visibility` run in 2 waves via `UPDATE ... RETURNING`; `POST /api/shares` and `PUT /api/shares/:slug` run in 3 waves.
- **Worker hot-path CPU (`src/zip.ts`, `src/config.ts`, `src/ticket.ts`, `src/http.ts`, `src/index.ts`):** slice-by-4 CRC-32 tables, synchronous stored entry checks, and bounded parallel inflate (`CONCURRENCY = 4`) with immediate sibling cancellation (`7x`–`10.8x` faster 50-file ZIP validation); 8-field tuple cache in `readConfig()` (`189x` faster); `CryptoKey` + AAD cache in `src/ticket.ts`; single URL parse and zero-copy R2 streaming for `/raw` pages.
- **Wire bytes & modern web rendering (`src/pages.ts`, `site/public/style.css`):** lossless inline and landing CSS minification, resolved style-hash caching, fast `escapeHtml()`, and clean `@media print` styling (-11.7% raw / -13.9% Brotli on Instance pages; -21.7% on landing `style.css`; zero visual change and zero WCAG 2.2 AA axe violations).
- **CI & mutation test speed (`test/global-setup.ts`, `scripts/mutate.mjs`, `.github/workflows/release-validation.yml`):** lazy `wrangler dev` / cert / CLI setup skips global boot for pure-unit test runs (-86.7% wall on single pure-unit mutations); manifest-verified pre-migrated D1 template reused across multi-mutation runs; pinned `actions/cache` for pnpm store and `~/.agent-browser/browsers`.

### Security

- **Revocation containment on Author destructive forms (`src/store.ts`, `src/index.ts`, `src/pages.ts`):** `POST /erase`, `Store.eraseShare()`, and `POST /tokens/:id/revoke` now reject pre-`revoke-all` Access sign-ins against `revocations(at)` (`NOT_REVOKED_SINCE`), returning `403` (`stale-sign-in` in en and pt-BR).
- **Persistent erase prefix sweeps (`migrations/0010_erase_sweeps.sql`, `src/store.ts`, `src/index.ts`):** `Store.eraseShare()` atomically records the erased slug in `erase_sweeps`, `Store.eraseBodies()` clears it only after the paginated R2 prefix sweep finishes, and `scheduled()` drains pending sweeps with per-slug failure backoff so `waitUntil()` termination or transient R2 list failures cannot leave erased objects orphaned indefinitely.
- **ZIP inflate cancellation & bounded stream decoding (`src/zip.ts`, `src/http.ts`):** active sibling inflate readers cancel immediately via `abortBatch()` and settle via `Promise.allSettled()` before rethrowing; `readStreamText()` enforces an explicit byte ceiling.
- **Independent security audit (`docs/security/AUDIT_REPORT.md`):** full-layer audit + 5 independent cross-model adversarial review rounds (Codex `gpt-6.2-sol` high); 298 verified mutation anchors.

## [0.1.26] - 2026-11-28

### Fixed

- **Setup runs the project's own `cf`:** `cf` 1.0.0-beta.28 is now a pinned dev dependency, and setup, token and site-deploy call `node_modules/.bin/cf` the way they already call Wrangler. A global `cf` of another version (0.15.0 lacks renamed commands such as `zero-trust organization get`) no longer breaks setup.

### Security

- **Ticket key rotation races (`scripts/token.mjs`):** revoke-all now also requires the active deployment after the new `TICKET_KEY` to be one that a secret change created (Cloudflare's `workers/triggered_by: secret` annotation). An ordinary rollout or rollback of an older version that was inactive before the upload, landing during revoke-all, no longer passes as the new key. The check does not tie that deployment to this particular upload, and nothing can see a deployment made after its last read: avoid deploying while revoke-all runs. Old tickets end as the new version propagates location by location, and a later rollback to a version from before revoke-all accepts them again until they expire: run revoke-all again after one.

## [0.1.25] - 2026-11-27

### Security

- **Token creation after revoke-all (P-15, `migrations/0009_revocations.sql`, `src/store.ts`, `src/access.ts`, `scripts/token.mjs`):** `pnpm run token revoke-all` now records its time in a one-row `revocations` table before it revokes every token, and `POST /tokens` creates a token only when no revocation is recorded at or after the sign-in's Access JWT `iat`, in the same statement as the insert. A token-creation request whose sign-in predates revoke-all, including one already in flight, is refused with `403`. The `/tokens` page asks the Author to sign in again, in English and pt-BR. A sign-in whose JWT has no `iat` never creates a token. The formal model gains the containment step and a bug replay.
- **ASCII-only email fold (`src/access.ts`, `src/config.ts`, `scripts/setup.mjs`):** the Allowlist check trimmed and lowercased a sign-in's email with Unicode-wide `trim()` and `toLowerCase()`. So a different mailbox, such as one with U+212A KELVIN SIGN or a non-breaking space around the address, could fold onto an Allowlisted address. The Worker now trims only spaces and tabs from the claim and lowercases only `A`–`Z`. Config and setup also lowercase only `A`–`Z` in the Author and Allowlist.
- **Ticket key rotation (`scripts/token.mjs`):** after revoke-all puts a new `TICKET_KEY`, it now fails unless the Worker's active deployment is exactly one new version at 100%. An older version left in the deployment, even at 0%, could still accept old tickets through a version override. Its retry messages now repeat the run's own target: `--config`, plus `--local --persist-to` for a local run, so following one never reaches the deployed Instance.

### Changed

- **Setup refuses a configured email with a non-ASCII capital (`scripts/setup.mjs`):** 0.1.24 stored such an Author's rows under the email's Unicode lowercase, which the ASCII-only fold no longer produces. Write the address in lowercase in the Instance file.

### Documentation

- `docs/operator.md`: before a D1 restore, record each Share's visibility, deletion, expiry and Versions, then reapply what the API can redo. Setting `mfa: false` leaves an application's MFA on until it is turned off in Zero Trust.
- `docs/privacy.md`: names the credentials a Workers Logs error record may carry.

## [0.1.24] - 2026-11-25

### Security

- **Revocation stops writes in flight (H2-1, `src/store.ts`, `src/api.ts`):** every token-authorized Store write re-checks in its liveness-deciding statement that its token is unrevoked, so a write whose body was still uploading when the token was revoked no longer lands; the API answers `401`. The same applies when a token revokes another token, and every other write answer except success re-checks the token: `401` if it is now revoked, `503` if the check fails, so a revoked token's status codes do not tell it which Shares exist. Covered by `test/revoke-in-flight.test.ts`, a new `CONTAINMENT_NO_POST_REVOKE_WRITE` model invariant with its replay (9 historical bug replays), and nine mutation anchors.
- **CLI listing memory cap (H4-1, `packages/cli/src/bin.ts`, `packages/cli/src/api.ts`):** `htmlgate list` stops with `bad_response` (exit 8) once the rows it holds pass 64 Mi characters, and Share `metadata` is validated as a flat string map, so a hostile Instance can no longer exhaust memory or trigger serialization errors with many large pages or deeply nested metadata. The terminal table pads each column to at most 200 characters, so one long title no longer pads every row to its length.

## [0.1.23] - 2026-11-25

### Security

- **Store lifecycle CAS & quota accounting (`migrations/0008_trash_nonce.sql`, `src/store.ts`, `scripts/storage-status.sql`):**
  - Added per-write random `trash.nonce` (`lower(hex(randomblob(8)))`) and updated `Store.emptyTrash()` to compare `(body_key, due_at, nonce)` via a bijective two-binding tuple across all 50 batch rows (100 D1 parameters, 45 total D1+R2 ops per cron run) while `Store.dueNow()` advances `due_at` on already-due conflicts and writes a fresh `nonce`. Closes two-worker same-millisecond, backward-clock-skew, and rolling mixed-version delete races; formally verified across 791,308 reachable states and 8 historical bug replays (`pnpm run verify:model`).
  - Enforced `VERSION_FLOOR` (20 KiB) on `trash` rows across `ROOM`, `dueNow()`, `expire()`, `addVersion()`, `eraseShare()`, `eraseBodies()`, and `scripts/storage-status.sql`.
  - `Store.expire()` now scrubs `title`, `description`, `tags`, and `expires_at` on expired Shares while marking legacy versionless expired rows deleted (`deleted_at = COALESCE(deleted_at, expires_at)`) in bounded batches.
  - Scoped `Store.versions()` and `Store.version()` by `author` at the SQL layer.
- **ZIP archive verification (`src/zip.ts`):**
  - Verifies non-directory macOS metadata entries (`__MACOSX/*`, `.DS_Store`) against size limits and deflate/CRC checks, and blocks directory entries carrying payloads (`csize > 0` beyond a verified 2-byte empty deflate stream).
  - Enforces POSIX `S_IFMT` symlink and special-file rejection regardless of `madeBy` host OS (including macOS `madeBy=19`).
  - Rejects polyglot bytes before entry 0, non-zero `diskStart`, LFH/CD encryption/bit-3/CRC/size mismatches, unvalidated bit-3 data descriptors, malformed extra headers, ZIP64 (`0x0001`) and Info-ZIP Unicode Path (`0x7075`) extra fields, and Unicode control/formatting characters in paths.
- **Browser isolation, HTTP & API hardening (`src/http.ts`, `src/index.ts`, `src/api.ts`, `src/access.ts`, `src/config.ts`, `site/src/worker.ts`):**
  - Added `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin` (preserving `cross-origin` on site files, `/p/<slug>/card.jpg`, and landing `/media/*`), `Permissions-Policy`, and `X-Frame-Options: DENY` on non-raw HTML and JSON responses; added `referrerpolicy="no-referrer"` on the Share viewer iframe and CSS `unicode-bidi: isolate` on user-controlled text.
  - Hardened `serveTicketFile()` expired-ticket navigation redirects to require a 24h grace window, valid site path, and live Share before issuing `303`.
  - Short-circuited unmatched `/p`, `/p/*`, and non-GET/HEAD `/robots.txt` before Access JWT verification; capped Access JWT length at 8 KiB, rejected non-`"app"` JWT `type`, and tightened `ACCESS_TEAM_URL` validation.
  - Added linear pre-parse `checkJsonShape()` bounding nesting depth (`<= 8`) and structural delimiters (`{`, `}`, `[`, `]`, `,`, `:`; `<= 1000`); blocked Unicode `Cc`/`Cf` control and Bidi characters in Share titles and descriptions (allowing `\t`/`\n`/`\r` in descriptions).
  - Replaced `TYPES` MIME map with a null-prototype dictionary (`Object.create(null)`).
  - Restricted landing `referer` analytics extraction to `http:`/`https:` URLs.
- **CLI & operator tooling (`packages/cli/src/*`, `scripts/*`):**
  - Refused symlinked `.htmlgate` parent directories and target config files (`O_NOFOLLOW`) in CLI project config loading.
  - Enforced strict same-origin Share URL validation and normalization (`normalizeShareUrl`), terminal control/Bidi sanitization on all text and JSON outputs, and a 500-page ceiling plus non-negative `total_pages` check on `htmlgate list`.
  - Hardened `scripts/setup.mjs` with `.instance` symlink checks, atomic `0600` config writes (`0700` directory), expanded clean-tree `DEPLOYED` guards (`package.json`, `pnpm-lock.yaml`, `tsconfig.json`), strict flag parsing, `org.auth_domain` host validation, bounded DNS pagination, and fail-closed `verifyAccessApp()` (re-reading partial Access API responses).
  - Hardened `scripts/cli-install.mjs` (stdin tar bytes without TOCTOU re-read, `refs/tags/` qualification, non-symlink metafile checks), `scripts/site-deploy.mjs` (strict HTTPS Access host check and Worker destination check), `scripts/token.mjs` (strict flag parsing), `scripts/bench.ts` (stripped tokens from browser env, 10-minute expiry on `--live` fixtures, `--site` origin validation), and `scripts/perf/edge.mjs` (`--url` operands, `--base` and `--gap` validation).

### Fixed

- Combined Author home and `/metrics` Share listing with 30-day/all-time view counts into a single atomic CTE query (`Store.recentShares`), preventing concurrent-update zeroed view counts and replacing full `share_views` scans with primary-key lookups while staying within 1 D1 wave.
- Fixed `POST /erase` re-renders dropping 30-day view counts, aligned the 30-day window to 30 inclusive UTC days (`-29`), unwrapped IPv4-mapped IPv6 addresses in `VIEW_LIMIT` `network()`, and fixed duplicate `expires_at` query parameter detection on ZIP publishes.
- Fixed `htmlgate list -n <N>` multi-page offset drift (keeping `pageSize` constant across pages), bounded CLI file reads to 64 KiB chunks, closed leaked file descriptors on Linux `readlink` errors, stripped trailing slashes on `publish` paths, skipped `__MACOSX` when zipping folders, forwarded `--title ""` on `update`, mapped `https_required` to exit code `8`, capped interactive stdin reads, and restored raw TTY mode on `SIGINT`/`SIGHUP`.
- Fixed `scripts/mutate.mjs` replacement `$` handling and expanded the mutation suite to 262 anchors; extended `scripts/lint.mjs` to catch `Response.json`/`redirect`/`error`, trailing fetch spreads, `@ts-nocheck`, and `ctx["access"]`.

### Changed

- Modernized the landing and Instance stylesheets with `color-mix(in oklab, ...)`, `@view-transition`, progressive `::details-content` FAQ animation, accessible `<pre role="region">` code blocks, and updated EN/pt-BR privacy notices (using `tíquete` per `GLOSSARY.md`).
- Updated `formal/verify.ts` to extract `src/store.ts` and `scripts/token.mjs` symbols via TypeScript AST rather than string slicing, and removed the expired `pnpm-workspace.yaml` release-age exclusion.
- Pruned redundant historical/mocked tests while preserving all 262 mutation anchors and parallelized stalled-server CLI timeout checks.

## [0.1.22] - 2026-11-22

### Fixed

- `pnpm run setup` now calls `cf zero-trust organization get` and `cf r2 buckets domains managed get <bucket>` to match Cloudflare's `cf` v1 CLI subcommand names.

0.1.21 was tagged before deployment caught the `cf` CLI subcommand rename on the owner's machine.

## [0.1.21] - 2026-11-22

### Fixed

- `Store.dueNow()` advances `due_at` by 1 ms on a same-millisecond conflict with an existing `trash` row, preventing `Store.emptyTrash()` from dropping a freshly re-ledgered upload row and leaving an untracked R2 object behind (found by the new formal model checker and reproduced on real SQLite).
- `scripts/site-deploy.mjs` paginates Cloudflare Access applications via `listApplications()` instead of reading only the first page.
- `scripts/smoke.mjs` disables automatic redirects on authenticated archive downloads and card probes, and validates numeric environment overrides (`HTMLGATE_LIVE_GAP_MS`); `scripts/bench.ts` validates finite numeric arguments/environment overrides (`--runs`, `HTMLGATE_BENCH_BUDGET_MS`, `HTMLGATE_LIVE_GAP_MS`) and disables redirects on local token setup.
- All Instance `Response` construction in `src/` routes through `src/http.ts` (`bytes()`, `copyResponse()`), enforcing the baseline security headers structurally.

### Added

- Repository invariant linter (`scripts/lint.mjs`, `pnpm run lint`, 9 AST rules plus version sync) and release version synchronizer (`scripts/sync-version.mjs`, `pnpm run version:sync`) wired into `pnpm run check` and CI, backed by negative tests (`test/lint.test.ts`).
- Exhaustive BFS formal model checker (`formal/store-lifecycle.model.ts`, `formal/verify.ts`, `pnpm run verify:model`) and project-local verification skill (`.claude/skills/store-lifecycle-verification/SKILL.md`), verifying 104,068 reachable `Store` lifecycle states and `revokeAll` containment with 7 historical/discovered bug replays wired into `pnpm run check` and CI.
- `init.sh` helper script for reproducible local check/lint/model-verification runs.

### Changed

- Encoded HTML escaping as a branded `SafeHtml` type in `src/pages.ts`, named key invariants (`MAX_UNBIASED_BYTE`, `fromCanonicalBase64url`, `RESERVATION_TTL_MS`, `hasLegacyD1BodiesTable()`), and removed redundant comments across `src/`, `site/src/`, `scripts/`, and `packages/cli/src/`.
- Pruned historical pre-0.1.0 rename fixtures and duplicate mocked/source-regex tests after folding unique DB and asset-server assertions into surviving suites while preserving all 250 mutation anchors and every security, privacy, accessibility, license, and performance check.

## [0.1.20] - 2026-11-21

### Fixed

- Setup keeps scheduled cleanup off for Instances marked as staging, including during their initial deployment. The API and erasure confirmation explain when scheduled cleanup applies.

## [0.1.19] - 2026-11-21

### Security

- First setup proves the identity of pre-created storage and records newly created resource identities for safe retries. Setup refuses ambiguous resources before migrations or deployment.
- Emergency revocation verifies the account, Access application, active Worker and storage bindings before provider writes. Single-token revocation distinguishes a revoked token, an already revoked token and an unknown ID.

### Changed

- The CLI explains that making a Share public opens its retained Versions and subsequent Versions while it stays public. The signed-in Author view links to the Public address of the Version shown.
- English and pt-BR explain the scope of the Allowlist and the difference between immediate access removal and asynchronous physical erasure.
- The Operator guide covers safe recovery, cron quiescence, inventory reconciliation, and both Access applications at teardown. Added a read-only storage and cleanup report.
- CI uses the Node pin in `.nvmrc`. The local benchmark includes the Gated Site viewer and its stylesheet.

- Agent instructions: `docs/agents/issue-tracker.md` no longer blames a commitless parent repository (the
  parent directory is no longer a Git repository); research worktrees are still made by hand under
  `.scratch/wt/`. A new `.claude/settings.json` refuses force-adding ignored files and removing the CLI's
  `LICENSE`, asks before a live site deploy, a production `setup` and edits to `docs/perf/budgets.json`, and
  adds a Stop gate on `pnpm run check`.

## [0.1.18] - 2026-10-31

### Security

- A Share's page now counts as viewed at most once a minute per network address (a new `VIEW_LIMIT` rate limit,
  keyed on the address and the Share; an IPv6 address by its /64, the block one subscriber holds). Before, any client could inflate a Public Share's count, and cost a database
  write, with every repeated request. The address keys Cloudflare's rate limiter and is never written; an Instance
  without the limit counts nothing. Run `pnpm run setup` to add the binding.
- The storage cap counts what a Version makes the Instance hold: its body plus, for a site, its file index in the
  database, and never less than 20 KiB, which covers a Share's largest title, description and metadata. Before, a
  site of empty files with long names, or a run of empty pages, grew the database outside the cap. On an Instance
  near its cap, small Shares now use more of it.
- `pnpm run token revoke-all` ends every way in at once. It checks that Wrangler and `cf` use the same account,
  then revokes every Access sign-in to the Instance (so a stolen session cannot make a token meanwhile), every token,
  and replaces `TICKET_KEY`, in that order. Each step is safe to repeat (docs/operator.md, "Stop a caller").
- htmlgate.com publishes `/.well-known/security.txt`, pointing at private vulnerability reporting. The landing's
  privacy notice now says how an Instance counts views.
- Local development: undici under miniflare goes to 7.30.1 (eight advisories), by a pnpm override until Wrangler
  carries it past the release-age rule.

### Added

- `mfa` in `instance.json` (off by default): signing in to the Instance also asks for a second factor the Zero
  Trust organization allows, once a day. Enrol an authenticator first (docs/operator.md, `instance.json`).

## [0.1.17] - 2026-10-31

### Changed

- Fewer sequential trips to the database, each about 176 ms from Brazil to a D1 in North America (a route-level
  estimate, `docs/perf/BASELINE.md`): every API request finds its token and records its use in one round trip
  instead of two; the Author's home and `/metrics` send their reads together (2 trips to 1); the Share list reads
  its total and page in one batch, and a Share's Versions are read alongside the Share check (4 trips to 2 each,
  with the token change). Publishing, a new Version, edits and visibility changes each make one trip fewer.
  Behaviour is unchanged, failure paths included: a Share that is not the Author's is still a 404 when a read
  fails, and an unknown or revoked token is still a 401 when the database refuses writes.

### Added

- `docs/perf/`: the measurement harness and its results. `scripts/perf/edge.mjs` measures time to first byte from
  where it runs (new and warm connections, A/A or Version-pinned A/B); `scripts/perf/roundtrips.ts` counts the
  database round trips on each route's critical path, and `test/roundtrips.test.ts` holds every route to its
  ceiling in `docs/perf/budgets.json`.

## [0.1.16] - 2026-10-20

### Fixed

- `pnpm run setup` now finds the robots application by the path it answers as well as by its name, and refuses with a
  clear message when another application already owns `<host>/robots.txt` instead of failing on Cloudflare's
  `application_already_exists`. An application made by hand for that path can no longer turn into a 409 or be silently
  repointed.

0.1.15 was tagged but never deployed.

## [0.1.15] - 2026-10-20

### Fixed

- The four tests that do dozens of round trips or multi-megabyte bodies in `test/limits.test.ts` now carry a 60-second
  timeout. On a loaded three-core runner one of them hit Vitest's five-second default during the mutation gate, which
  the gate can only report as BROKEN, and the release could not be certified. A slower machine now reports a failure,
  not a timeout.

0.1.14 was tagged but never deployed: its only open question was this gate run.

## [0.1.14] - 2026-10-20

### Fixed

- A Public Share's link showed its card on WhatsApp but not on X. The Instance's `robots.txt` sat behind Cloudflare
  Access, so no crawler could read it, and X refuses to build a card for a site whose `robots.txt` it cannot fetch
  (WhatsApp's unfurler ignores `robots.txt`, which is exactly the difference). `pnpm run setup` now creates a second
  Access application, `htmlgate: <name> robots`, that opens that one path with a `bypass` policy, and the policy allows
  `Allow: /p/` with `Disallow: /`: a Public Share is readable by crawlers, everything else stays out, and the pages keep
  `noindex`.
- `pnpm run smoke` checks that a crawler gets 200 from `robots.txt` and that the policy names `/p/`, so a missing bypass
  application is caught on the deployed Instance.

X caches a card per URL: a link it has already fetched keeps its old (image-less) card, so test with a URL it has not
seen, such as the same link with `?v=2`.

## [0.1.13] - 2026-10-20

### Fixed

- The card image moved from `/og.jpg` to `/p/<slug>/card.jpg`. The gateway override for a new top-level path was
  persisted on the Access application and still answered 302 to the sign-in page, while the prefix `/p/` passed on the
  same application: the image now lives under the prefix the edge already leaves public, so this feature needs no gate
  change, each Share gets its own cache key, and a Gated Share's image answers not-found like its page. Plan 017
  records the experiment.

0.1.11 and 0.1.12 were tagged but never deployed.

## [0.1.12] - 2026-10-19

### Fixed

- The card image kept the Instance's hardening headers (`nosniff`, HSTS, referrer policy) and is the one response whose
  cache policy is not `no-store`; `AGENTS.md` and `PRODUCT.md` now name that exception instead of contradicting it.
- The image's bundling rule names the media directory rather than every JPEG, and a test asserts the generated deploy
  config keeps it, so development and deployment cannot drift.
- Tests now cover the description's escaping in the card, the public flag as the guard that enables it on the public
  path, and the image's headers. `docs/operator.md` says the description goes to the card and not to the page, and that
  re-gating a Share does not clear a crawler's cache.

0.1.11 was tagged but never deployed.

## [0.1.11] - 2026-10-19

### Added

- A Public Share's link now unfurls with a large card on X, WhatsApp and the other Open Graph consumers: the Share's
  title, its description (or a neutral sentence when it has none) and the Instance's poster image at
  `/p/<slug>/card.jpg`, which a crawler fetches without a session. The image sits under the prefix Cloudflare Access
  already leaves public, so the gate configuration needs no special case; a Gated Share's image answers not-found, like
  its page. `pnpm run smoke` checks both, and `docs/operator.md` says how to share a link that previews.

### Fixed

- A **Gated** Share deliberately gains no card: its page is behind the gate, and no title, description or image may
  reach a crawler's cache. A mutation control and a test hold that line, and the same test shows the card appearing the
  moment the Share is made public.
- The viewer page read the Share without its description, so a description the publisher wrote never reached the
  page; it is selected now and feeds both the card and the page.

## [0.1.10] - 2026-10-19

### Fixed

- On a phone the report kept both counts, but left the all-time figure unlabelled under the 30-day one. It now shows
  its own "Total" label, the way the token list reveals its labels on narrow screens, and the breakpoint is a container
  query like the board's.
- The browser assertion that guards the report measured the whole cell, whose screen-reader label holds "30 days" — so
  it passed on a cell with no number at all. It now measures the number element itself and requires a visible digit, and
  a Share with no opening yet is measured too.
- `pnpm run cli:formula` prunes the source archives the formula no longer references, so `Formula/sources/` holds the
  one archive the tap installs from.

0.1.9 was tagged but never deployed.

## [0.1.9] - 2026-10-19

### Fixed

- `/metrics` rendered its counts in a column that looked empty: the numbers were there but the "no opening yet" text
  sat inside the screen-reader-only label, and the Share's slug used the board's dark flap cells, which tile the whole
  column on the light ground and leave the glyphs unreadable. The row is now a plain table row: the title with its
  slug in muted mono, and both counts always visible as numbers, a zero in a quieter tone. The all-time column drops
  on phones.
- A browser test now measures the report in a real browser (no flap cells, the count inside the card, a digit in the
  cell), so a layout that looks empty cannot pass again; the metrics test asserts the number sits outside the label.

## [0.1.8] - 2026-10-19

### Changed

- `/metrics` is in the page budget: the bench measures it with the 50 Shares it already seeds, so the report's
  render cost is gated like every other page.
- A test and a mutation control now cover the count's live guard: a view that arrives after an erasure, or for a
  Share whose date has passed, stores nothing.
- The README's routes table lists `/metrics` with the other Author-only pages.

0.1.7 was tagged but never deployed (its checks were the same tree plus these).

## [0.1.7] - 2026-10-19

### Fixed

- The hourly cleanup left an expired Share's counts behind: the delete of `share_views` ran after the delete of
  its Versions, and `due` selects Shares that still have Versions, so the batch just purged matched nothing and
  the next batch lost its rows instead. The counts now go first, in the same batch, and a test asserts that a
  purged Share keeps none and a live one keeps its own.
- A view written between a page read and an Author's erasure no longer creates a row nothing would delete: the
  insert only lands while the Share is live.
- `/metrics` lists your 500 most recently updated Shares, which is what the docs now say, and the hourly
  cleanup's query budget comment counts the fourth statement (32 of Workers Free's 50).

0.1.6 was tagged but never deployed.

## [0.1.6] - 2026-10-19

### Changed

- The metrics report is about this Instance's Shares, not the landing's pages: the home's board carries each
  Share's views over the last 30 days, and `/metrics` lists your 500 most recently updated Shares with their
  30-day and all-time counts and a button that opens each. The landing-page snapshot from 0.1.5, its sync command and its API are gone.
- Views are counted on the server, from the request a browser already sends, as one row per Share and UTC day
  (`share_views`): no cookie, no script, no visitor, address or identifier. Raw bytes, a prefetch and a page
  that does not exist are not views. Erasing a Share drops its count in the same transaction; the hourly
  cleanup erases them with an expired Share's bodies. `docs/privacy.md` lists the new table, and the landing's
  FAQ now says what an Instance counts and what it does not.

## [0.1.5] - 2026-10-19

### Added

- `/metrics` on the Instance, for the Author only: the counted pages of a site as a table, one row per
  page with its views, when it was last opened, and a button that opens that page; a "Métricas" button
  in the top bar and on the home. `pnpm run metrics:sync` reads the counts from Workers Analytics Engine
  with the Operator's `cf` login and stores the snapshot through the API — a Worker writes Analytics
  Engine and cannot read it, so no Cloudflare credential reaches the Worker.

## [0.1.4] - 2026-10-19

### Fixed

- The invalid-budget-override control no longer depends on the host: CI falls back to 150 ms, so the
  control clears `CI` in its child and pins the 50 ms budget it asserts.
- The shebang comparison is byte-exact on the body after the first line, instead of a UTF-8 round trip.
- A control now refuses a launcher whose shebang points at another interpreter, which is the rejection
  side of the Homebrew rewrite.
- `Formula/sources/` keeps only the archive the formula references; the superseded ones are gone.
- The installer examples in both READMEs describe the version pattern instead of a fixed old version.

## [0.1.3] - 2026-10-19

### Fixed

- The installer's new symlink refusal rejected a correct keg: Homebrew links `bin/htmlgate` onto PATH with a
  relative symlink by design. The keg's launcher is now the file that is checked, and the PATH link must
  resolve back to this keg.
- The mutation control for stale installed bytes pointed at the comparison it replaced; it plants the
  current one, so a removed artifact check is caught again.

0.1.1 and 0.1.2 stay tagged as checkpoints; their installer refused a correct install.

## [0.1.2] - 2026-10-19

### Fixed

- `pnpm run cli:install` refused a correct Homebrew install: the formula's compiler rewrites the
  installed `dist/bin.js` shebang to the Homebrew node it depends on, and the artifact check compared
  it byte for byte against a plain build. The check now accepts exactly that one rewritten line and
  nothing after it, and still refuses a symlinked `libexec` or `bin/htmlgate`.
- The page-budget override test now pins an invalid `HTMLGATE_BENCH_BUDGET_MS`, so a value that is not
  a positive number cannot silently disable the budget again.
- The CI step is named for the budget it enforces (50 ms locally, 150 ms on the runner), so a release
  record cannot read a 150 ms run as a 50 ms result.

## [0.1.1] - 2026-10-18

### Added

- Every page shows the release it runs: the Instance's pages carry it in a footer (the viewer's bar,
  so it never covers the Share) and every landing page carries the same number, privacy notices and
  404 included. `test/version.test.ts` keeps them equal to `package.json`.
- The landing's FAQ answers what its page counts record, in both languages.
- The landing counts each page a browser opens, server-side in Workers Analytics Engine: the page,
  its status, the country and the referring site's hostname. No cookie, no script, no IP address or
  browser details, so it needs no cookie banner; both privacy notices say what is counted and that
  Cloudflare keeps it 3 months. README shows the `cf` query for views per page. Instances are unchanged.

### Fixed

- `pnpm run cli:install` reads one formula's receipt instead of every installed formula (which
  overflowed the buffer) and checks the licence and README where Homebrew puts them, in the keg
  root, instead of a libexec layout Homebrew never produces.
- CI measures page loads against the 3-core runner's allowance (150 ms) rather than the 18-core dev
  machine's 50 ms, which no commit could meet on `macos-15`.
- Two tests no longer depend on host load: the write-limit burst finishes inside its own minute, and
  a cut endless body is an assertion rather than a runtime error.

## [0.1.0] - 2026-10-18

Initial public release. htmlgate is a self-deployed, private-by-default HTML host that each
Operator runs in their own Cloudflare account: an agent publishes a Share (one HTML page or a
static site from a zip or a folder) and gets a stable URL that opens only for people on the
Operator's Allowlist after they sign in, unless that one Share is made public.

### Added

- The Instance Worker, the `htmlgate` CLI, the landing site, setup and release tooling, and the
  full test suite (typecheck, integration tests through `wrangler dev`, browser tests, the
  mutation gate and the page budget).
- Gated and Public Shares with per-Share expiry, version history (20 Versions), tags, sites
  from zips or folders, tickets for Gated site files, and erasure by the Author.
- Operator documentation in `docs/operator.md` and `docs/privacy.md`, security reporting in
  `SECURITY.md`, and the visual system in `DESIGN.md`.
- An Instance with a Custom Domain answers only there, its workers.dev hostname off, because the
  Access application gates the Worker itself. Instances keep no per-request logs by default:
  Workers Logs keep only the Worker's unexpected errors, and the landing keeps its own (3 days).
- Localized Open Graph and large-image social cards for both landing languages, using the
  public brand poster, with crawler regression tests for the HTML and JPEG responses.
- Regression tests and mutation controls for release-readiness protections.
- Deterministic, checksum-verified CLI source archives for single-commit releases, with
  Homebrew rebuild-receipt and installed-artifact verification.

### Fixed

- Update the browser regression driver to 0.39.1 for upstream Chrome stderr, daemon and
  command-replay fixes, preserving browser assertions and timeouts.
- Setup and landing deployment refuse unversioned copies inside another Git checkout while accepting clean clones, registered worktrees and symlink aliases.
- Expiry guidance distinguishes immediate 404 responses from bounded hourly physical cleanup,
  with retries and no guaranteed deletion deadline. Operator guidance covers compromised devices,
  separate credential/session revocations, and contained restores that reapply revocations and erasures.
  Privacy notices disclose authentication data processing by an external sign-in provider when chosen.
- ZIP publishing and updates preserve literal metadata keys such as `__proto__` and reject
  unknown top-level query fields.
- Setup verifies the existing Worker's Access association and every traffic-serving version's
  storage bindings before changing it. A marked, closed first deployment can resume safely.
- Setup completes ordered R2 bucket discovery before creating resources and refuses reused
  buckets with public domains or an unknown privacy state.
- Mutation validation rejects skipped and pending controls, including runs that also contain
  a failed assertion. Installer controls run separately from conditional Git release checks.
- Public clones carry the historical mutation baseline needed by their tests.
- Smoke checks require a genuine HTTPS Access hostname and bound request and body reads.
- The CLI source archive is byte-identical under any packaging umask, so a restrictive umask no
  longer makes `cli:install` refuse a correct release as stale.
