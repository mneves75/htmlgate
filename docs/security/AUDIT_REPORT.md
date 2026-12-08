# Security audit, 2026-12-08

Baseline: `main` at `6235dd4` (v0.5.2). Hardening & formalization branch: `security/28-point-audit-hardening`.

This 28-point defensive security audit focused on the v0.4.0–v0.5.2 surfaces (`src/index.ts`, `src/ui-api.ts`, `src/share-settings.ts`, `src/store.ts`, `src/access.ts`, `src/api.ts`, `src/ticket.ts`, `src/zip.ts`, `src/http.ts`, `packages/cli/src/`, `scripts/`, `skills/htmlgate/SKILL.md`, and `formal/`), adding a 10th TLA+ formal model (`ShareSettingsConcurrency.tla` via `everystate@0.4.3`, 25,912 distinct states, 373,149 generated, 0 violations; 10 models total, 46/46 bug replays caught), deterministic `fast-check` property tests + E2E regressions (`test/security-28point.test.ts`), 6 new mutation anchors (323 total verified anchors in `scripts/mutate.mjs`), and `pnpm audit --audit-level moderate` (0 vulnerabilities).

| ID | Title | Status | Severity | CWE | Fix |
|---|---|---|---|---|---|
| A4-01 | `src/index.ts` `TICKET_FILE` path regex capped sealed tickets at `1024` chars while `src/ticket.ts` `SEALED` raised valid multi-byte UTF-8 tickets to `1536` | Fixed | Low | CWE-20 | `security/28-point-audit-hardening` |
| A4-02 | `Store.uiSharesPage`, `Store.uiTokensPage`, `Store.listShares`, and `Store.useTokenWithShares` could pass overflowing float `OFFSET` or unbounded `LIMIT` to SQLite/D1 | Fixed (hardening) | Informational | CWE-20, CWE-400 | `security/28-point-audit-hardening` |
| A4-03 | `src/ui-api.ts` and `src/share-settings.ts` accepted 16-digit `expectedRevision` / `revision` strings above `Number.MAX_SAFE_INTEGER` | Fixed (hardening) | Informational | CWE-190 | `security/28-point-audit-hardening` |
| A4-04 | Non-finite `issuedAt` / `signedInAt` (`Infinity`, `NaN`) could bypass `<= 0` and SQLite `at >= ?` checks on `Store` revocation fences | Fixed (hardening) | Low | CWE-613 | `security/28-point-audit-hardening` |

- **A4-01 (`src/index.ts`):** Raised `TICKET_FILE` upper bound from `{40,1024}` to `{40,1536}` to match `SEALED` in `src/ticket.ts` so valid 239-character multi-byte UTF-8 recipient emails (producing 1,027+ character tickets) open `/f/<ticket>/...` files instead of failing with `404`. Covered by an E2E regression in `test/security-28point.test.ts` and a mutation anchor in `scripts/mutate.mjs`.
- **A4-02 (`src/store.ts`):** Added `paginationBounds(page, pageSize, maxPageSize)` clamping `page` to `[1, 1_000_000_000]` and `pageSize` to `[1, maxPageSize]` across `uiSharesPage`, `uiTokensPage`, `listShares`, and `useTokenWithShares`, preventing SQLite `datatype mismatch` errors on extreme float offsets (`1e20`) and unbounded `LIMIT -5` scans.
- **A4-03 (`src/ui-api.ts`, `src/share-settings.ts`):** Added `Number.isSafeInteger()` checks alongside `/^[0-9]{1,16}$/` on `expectedRevision` and `revision`, rejecting unsafe 16-digit integers above `9007199254740991` with `400` instead of silently rounding them to `409`.
- **A4-04 (`src/access.ts`, `src/store.ts`, `src/index.ts`):** Enforced `Number.isFinite(...)` in `signedPerson()` (`src/access.ts`), `Store.isSignInStale()`, `Store.createToken()`, `Store.revokeToken()`, `Store.revokeTokenFromSignIn()`, `Store.eraseShare()`, and `POST /erase` so non-finite `iat`/`signedInAt` values always fail closed as stale (`0` / `403`).
- **Formal state machine (`src/state-machines.ts`, `formal/tla/ShareSettingsConcurrency.tla`, `formal/verify.ts`):** Extracted `SHARE_SETTINGS_TRANSITIONS`, `resolveExpectedSettingsRevision`, `decideShareSettingsOutcome`, and `transitionShareSettings` in `src/state-machines.ts`, wired `decideShareSettingsOutcome` into `Store.updateSettingsAtomic`, and verified 25,912 distinct states (0 violations) and 6/6 bug replays (`NoStaleSignInCommit`, `NoLostUpdateOnAccess`, `AccessRequiresExpectedRevision`, `StaleTakesPrecedenceOverConflictAndMissing`, `RevisionStrictlyMonotonicOnCommit`, `TagsOnlyPreservesAccessMode`) with AST conformance checks across `src/store.ts`, `src/ui-api.ts`, `src/share-settings.ts`, and `src/state-machines.ts`.
- **28-point disposition summary:**
  - *1–4 (Reconnaissance, route tricks, token/Access/Guest scoping, public scraping):* Exact anchored regexes (`VIEW`, `SETTINGS`, `CARD_IMAGE`, `PUBLIC_FILE`, `TICKET_FILE` fixed by A4-01); `/admin`, `/docs`, `/API/`, `/UI/API/`, `;.json`, `//`, `..`, `%2f`, trailing slashes return `401`/`404`; `/metrics`, `/tokens`, `/ui/api/*`, `/assets/*` strictly require `signedIn && isAuthor`; `/api/onboard` is public metadata only; no public Share listing exists; `VIEW_LIMIT` + 12-char CSPRNG slugs protect `/p/`.
  - *5–12 (Sessions, token floods, SQL/LIKE/JSON-path/ID injection, JWT spoofing, OTP/webhooks, rate limits):* Malformed bearer tokens reject at `tokenDigest()` with 0 D1 calls (valid-format unknown tokens cost 1 0-row D1 batch, accepted per prior hardening note); `uiSharesPage`/`uiTokensPage` escape `\`, `%`, `_` in `LIKE ... ESCAPE '\'` and validate `TAG_KEY = /^[A-Za-z0-9_.-]{1,64}$/` with bound parameters (`A4-02` clamps `OFFSET`/`LIMIT`); `src/access.ts` pins `RS256`, JWKS `teamUrl`, `iss`, `aud`, `exp`/`email`, `type === "app"`, ASCII-only email folding, and finite `iat` (`A4-04`); OTP/webhooks strictly N/A (Cloudflare Access); `WRITE_LIMIT` keys by `token.id` and `VIEW_LIMIT` keys by IPv4 or IPv6 `/64` (including IPv4-mapped unwrapping).
  - *13–17 (Payments & credits):* Strictly N/A (zero checkout, billing, credit, or self-signup routes).
  - *18–22 (SSRF, redirects, CLI config, SKILL.md):* Zero user-controlled `fetch()` in Worker; `src/access.ts` `createRemoteJWKSet` pinned to config `TEAM_URL`; `packages/cli` enforces `redirect: "manual"`, HTTPS-only beyond loopback, `O_NOFOLLOW`/`O_NOFOLLOW_ANY` on `.htmlgate/config` and credentials, and origin-pinned tokens; `skills/htmlgate/SKILL.md` forbids printing/logging tokens or publishing without explicit user request.
  - *23–26 (Media/SVG/ZIP/PDF/JSON parsing DoS):* Zero server-side image/video decoding; `/s/*/raw`, `/p/*/raw`, `/f/*`, `/p/*/*/*` enforce `x-content-type-options: nosniff` and opaque `sandbox` (no `allow-same-origin`); `src/zip.ts` enforces bounds, overlap/gap/polyglot/symlink rejection, and 4-wide `abortBatch()` inflate cancellation; `src/index.ts` `headInsertOffset` and `src/api.ts` `checkJsonShape` run in $O(n)$ with bounded depth/tokens (`<= 8` / `<= 1000`); `readShareSettingsForm` bounds form bytes (`102_400`) and safe-integer revisions (`A4-03`).
  - *27–28 (Abuse & quotas):* Zero unauthenticated deploy/webhook triggers; `STORAGE_LIMIT_BYTES`, `VERSION_FLOOR` (20 KiB), `SITE_LIMITS`, and private-by-default (`gated`, `public = 0`) enforced at DB reservation (`ROOM`).

# Security audit, 2026-12-01

Baseline: `main` at `306240f` (v0.2.0). Overhaul & remediation branch: `feat/overhaul-v030`. Released in `0.3.0`.

This full-layer source, formal, and runtime audit covered every first-party layer (`src/`, `packages/cli/src/`, `site/`, `scripts/`, `migrations/0001`–`0011`, `formal/`, `.github/workflows/`, and dependencies), combining 8 TLA+ formal models via `everystate@0.4.3` (179,592 distinct states, 36/36 bug replays caught), 9 new deterministic property-based suites (`test/bug-properties-extended.test.ts`), `pnpm audit --audit-level moderate` (0 vulnerabilities), redacted `gitleaks` scans (0 real secrets), 301 verified mutation anchors, and two independent cross-model adversarial review & audit passes (Codex `gpt-6.2-sol` high).

| ID | Title | Status | Severity | CWE | Fix |
|---|---|---|---|---|---|
| A3-01 | `scripts/perf/edge.mjs` echoed rejected credential/query/fragment URLs in error messages sent to `stderr` | Fixed | Low | CWE-532 | `c739524` |
| A3-02 | `scripts/setup.mjs` `isGateRedirect()` did not reject embedded URL userinfo (`to.username \|\| to.password`) because `URL.origin` strips it | Fixed (hardening) | Informational | CWE-20 | `c739524` |
| A3-03 | `scheduled()` erase-sweep drain passed `2` rounds to `drain()` (which stops below `50`) while `docs/privacy.md` documented `500` trash rows | Fixed (operational) | Informational | — | `c739524` + follow-up |
| A3-04 | Candidate CI mode excluded `test/cli-release-tags.test.ts` wholesale, skipping tag-independent CLI archive parity | Fixed (release integrity) | Informational | CWE-345 | `c739524` |

- **A3-01 (`scripts/perf/edge.mjs`):** `parseBase()` now omits raw rejected URLs and Version pins from all thrown validation errors so secret-bearing inputs never reach captured terminal or CI logs. Covered by a regression test in `test/operator.test.ts` and a new mutation anchor in `scripts/mutate.mjs`.
- **A3-02 (`scripts/setup.mjs`):** `isGateRedirect()` now explicitly rejects `to.username || to.password` before comparing `to.origin === teamUrl`. Covered by `test/operator.test.ts`, `test/bug-properties-extended.test.ts`, and a new mutation anchor in `scripts/mutate.mjs` (301 total anchors).
- **A3-03 (`src/index.ts`, `src/store.ts`, `docs/privacy.md`):** `scheduled()` now explicitly runs 1 bounded erase-sweep pass (`ERASE_SWEEP_BATCH = 10` slugs) and `Store.eraseBodies()` batches its `extra` trash inserts and `DELETE FROM trash` + `clearSweep` statements into <= 2 D1 calls per slug regardless of object count, keeping hourly cleanup within Workers Free's 50-D1-call cap (<= 43 D1 calls, verified even with 20 due sweeps × 100 bodies each + 250 due trash rows); `docs/privacy.md` updated to reflect `revocations`, `erase_sweeps`, 10 pending erase sweeps, 400 due bodies per run, approximate per-location view limiting, and ticket bearer access semantics.
- **A3-04 (`.github/workflows/release-validation.yml`):** `mode=candidate` now explicitly runs `"current formula archive|release validation tag policy"` from `test/cli-release-tags.test.ts` so candidate CI enforces CLI archive parity alongside full release CI.
- **Residual operational notes:** Same prior residuals apply (H1-1 URL normalization, H5-1 Access IdP pinning, P-17 ticket propagation/rollback window, `everystate@0.4.3` dev-only lockfile pin, and optional `mfa: false` configuration on Instances that do not yet enforce web MFA in Zero Trust).

# Security audit, 2026-11-30

Baseline: `main` at `9333b5c` (v0.1.26). Feature & remediation branch: `feat/hillclimb-formal-pdf`. Released in `0.2.0`.

This full-layer source, formal, and runtime audit covered every layer of `htmlgate` (`src/`, `packages/cli/src/`, `site/`, `scripts/`, `migrations/`, `formal/`, `.github/workflows/`, and dependencies including `everystate@0.4.3`), combining TLA+ formal modeling (`everystate`), deterministic property testing (`test/bug-properties.test.ts`), real headless Chromium PDF verification, `pnpm audit --audit-level high` (0 vulnerabilities), and three independent cross-model adversarial review rounds (Codex `gpt-6.2-sol` high).

| ID | Title | Status | Severity | CWE | Fix |
|---|---|---|---|---|---|
| A2-01 | `POST /erase` and `POST /tokens/:id/revoke` did not fence pre-`revoke-all` Access sign-ins against `revocations(at)` | Fixed | Medium | CWE-613 | `4de0b58`, `5278866` |
| A2-02 (M1) | Initial Gated Site PDF redirect placed a live bearer ticket in the top-level URL (and Chromium PDF footers/links) | Fixed | Medium | CWE-598 | `5278866`, `1a933a1`, `6d5b9ee` |
| A2-03 (M2) | A failed R2 prefix scan after `POST /erase` could leave untracked R2 objects with no persistent retry record | Fixed | Medium | CWE-459 | `5278866`, `1a933a1` |
| A2-04 (M3) | Parallel ZIP inflate validation did not cancel sibling readers immediately on size-cap or stream failure | Fixed | Medium | CWE-409, CWE-400 | `5278866`, `1a933a1` |
| A2-05 (M4) | Initial TLA+ Store/Revoke models omitted create/soft-delete/upload-fail/per-token identity and runner timeout hardening | Fixed | Medium | CWE-693 | `5278866`, `1a933a1` |
| A2-06 | Pre-auth speculative queries on `GET /api/shares/:slug/versions` | Fixed | Low | CWE-400 | `5278866` |
| A2-07 | Print HTML injection lowercasing offset shift, HTML comment/quoted-attribute `<head>` matching, and unbounded stream text read | Fixed | Low | CWE-116, CWE-400 | `5278866`, `1a933a1`, `6d5b9ee` |
| A2-08 | Unverified D1 template reuse, narrow CI browser cache, candidate baseline test enforcement, and test fault-point reachability | Fixed | Low | CWE-345 | `5278866`, `1a933a1` |

- **A2-01 (Revocation containment on Author forms):** discovered via TLA+ modeling (`RevokeAllContainment.tla`). `Store.eraseShare()` and `Store.revokeToken()` now fence destructive SQL with `${NOT_REVOKED_SINCE}` bound to `signedIn.issuedAt`, and `POST /erase` / `POST /tokens/:id/revoke` reject stale sign-ins with `403` before lookup or mutation.
- **A2-02 (Credential-free direct Site PDF export):** Site PDFs are served directly (`200`) at `/(s|p)/<slug>/pdf` in 1 D1 wave (`Store.viewableVersion` extracts `index.html` metadata in SQL) with `<base data-htmlgate-base href="...">` (2-minute ticket for Gated sites). `?htmlgate_print=1` was removed so `allow-modals` never exists on `/f/` or `/p/<slug>/<n>/`. Right before `window.print()`, `cleanBase()` removes `<base data-htmlgate-base>` and strips any `a[href]`/`area[href]` whose resolved pathname starts with `/f/`.
- **A2-03 (Persistent erase sweeps):** `migrations/0010_erase_sweeps.sql` adds `erase_sweeps(slug, due_at)`, populated atomically inside `Store.eraseShare()`, cleared only after `Store.eraseBodies()` completes the paginated R2 prefix sweep, and drained by `scheduled()` with 5-minute per-slug backoff on failure so one failing slug cannot head-of-line block later sweeps.
- **A2-04 (ZIP inflate cancellation):** `src/zip.ts` bounds inflate concurrency to 4, tracks active `ReadableStreamDefaultReader` handles, cancels all siblings immediately via `abortBatch()` on oversize/corrupt/setup failure, and awaits `Promise.allSettled()` before rethrowing. *Residual:* `workerd`'s native `DecompressionStream` may still buffer internal codec chunks before JS reads them; uploads remain bounded by authenticated Publisher tokens, `WRITE_LIMIT`, and `SITE_LIMITS.zipBytes` (10 MiB).
- **A2-05 (Formal gate):** all 5 TLA+ models (`StoreLifecycle`, `RevokeAllContainment`, `TicketAccess`, `SetupOwnership`, `ViewerExport`) verify 120,562 distinct states with 0 violations and catch 25/25 bug replays. `formal/verify.ts` strips `EVERYSTATE_BINARY`, enforces a 60s timeout (never misclassifying timeouts as caught replays), requires completion banners + positive state counts, and checks all `Store.eraseShare` statements and `serveShare` `PRINT_HEADERS` wiring.
- **Residual risks:** (1) `everystate@0.4.3` is a dev-only native Rust binary exempt from pnpm's 7-day release-age wait (`pnpm-workspace.yaml`), lockfile-integrity-pinned with 0 install scripts and 0 advisories in `pnpm audit --audit-level high`. (2) Prior audit operational residuals (H1-1 URL normalization, H5-1 Access IdP pinning, P-17 ticket propagation/rollback window) continue to apply.

# Security audit, 2026-11-27

Baseline: `main` at `d3d5880` (v0.1.24). Remediation branch: `security/audit-remediation-3`. Released in 0.1.25.

The method was the same as on 2026-11-25. Planted violations measured the hunters' recall, and oracles ran against real jose, workerd and Chromium. P-15 was confirmed by a fresh refuting verifier and by a second model family (Codex gpt-6.2-sol). P-16 and P-17 came from leads that no fresh verifier was funded for; each was confirmed by a test that failed before its fix and a mutation anchor that was caught, and Codex gpt-6.2-sol reviewed the fixes. Only local harnesses ran against a local `wrangler dev` with dummy principals. The live Cloudflare checks were read-only. See [COVERAGE.md](COVERAGE.md).

| ID | Title | Status | Severity | CWE | Fix |
|---|---|---|---|---|---|
| P-15 | A token-creation request already authorized could commit after revoke-all's token sweep | Fixed | Medium (likelihood low, impact high) | CWE-613, CWE-367 | `cd3ed86`, `b38ab12`, `5b2a48f` |
| P-16 | The Allowlist check folded sign-in emails with Unicode-wide `trim()`/`toLowerCase()` | Fixed | Low (author's estimate, not independently scored) | CWE-178, CWE-289 | `834271a`, `2515131` |
| P-17 | revoke-all's ticket key rotation did not end tickets accepted by an older version left in the deployment | Fixed | Low (author's estimate, not independently scored) | CWE-613 | `dc36650`, `2515131` |

- **P-15:**
  - **What was wrong:** revoke-all ended Access sessions, then revoked tokens. A `POST /tokens` whose sign-in predated revoke-all, if it was still in flight, could insert a new token after the sweep.
  - **Fix:** revoke-all records its time, on D1's clock, before revoking tokens. `Store.createToken` inserts only when no revocation is at or after the JWT `iat`, in the same statement. Otherwise the request gets `403` and the page asks for a fresh sign-in.
  - **Residual:** this relies on Access issuing `iat` at sign-in; a sign-in without one never creates a token. A clock skew between Access and D1 widens or narrows the window by the size of the skew; a skew in the other direction fails closed.
- **P-16:**
  - **What was wrong:** Access may admit a different mailbox whose Unicode fold matches an Allowlisted address, for example one with U+212A KELVIN SIGN or a non-breaking space around it. The Worker then treated that sign-in as the Allowlisted person.
  - **Fix:** the Worker trims only spaces and tabs from the claim. The Worker, config and setup lowercase only `A`–`Z`.
- **P-17:**
  - **What was wrong:** a version left in the active deployment, even at 0%, still serves requests through version overrides with the old `TICKET_KEY`.
  - **Fix:** revoke-all now fails unless one new version serves 100%.
  - **Fix, 2026-11-28:** the active deployment after the new key must also be one a secret change created (`workers/triggered_by: secret`), so an ordinary rollout or rollback of an older, previously inactive version during revoke-all fails the check. It was the Low residual of the second-family review.
  - **Residual (Low):** the annotation is not tied to this upload, so a competing secret change by another account member could pass; and a deployment made after the check's last read is not seen. A version from before revoke-all keeps the old key, so rolling back to one at any later time accepts tickets issued before it again, until they expire within the hour. Avoid deploying during revoke-all, and run it again after such a rollback. Cloudflare also propagates a deployment location by location, so for a short window after revoke-all reports success a location still on the old version accepts an unexpired old ticket.

**Documentation only:**
- D1 restore replay (`9aa2b16`, `2515131`).
- The `mfa: false` lifecycle (`c49238b`).
- The credentials a Workers Logs error record may carry (`df28c8d`).

**Hardening note:** `POST /erase` under a sign-in issued before revoke-all is not fenced by the revocation time. It mints no credential.

# Security audit, 2026-11-25

Baseline: `main` at `e70b6ff` (v0.1.23). Remediation branch: `security/audit-remediation-2`.

This was a source-first audit of the Worker (`src/`), the CLI (`packages/cli/src/`), the landing (`site/`), the operator scripts (`scripts/`), migrations, the formal model, the Homebrew formula and CI. Hunters ran only local harnesses against a local `wrangler dev` with dummy principals; no deployed Instance, Cloudflare account or third-party system was probed. Passing scans and tests do not make the project secure, and this run does not claim complete coverage: see [COVERAGE.md](COVERAGE.md).

## Findings

| ID | Title | Status | Severity | CWE | Fix |
|---|---|---|---|---|---|
| H2-1 | Revoking a token did not stop a write whose body was still uploading | Fixed | Low | CWE-613, CWE-367 | `e76024d`, `3c2519c`, `ddcf5e4`, `dc3ada7`, `cd6a57e`, `36b3be3`, `51738d2`, `16f6c76`, `f9127d9` |
| H4-1 | `htmlgate list` kept every page in memory with no total cap | Fixed | Low | CWE-770 | `9e6df7a`, `531d7cd`, `e836545` |
| H1-1 | People routes depend on the zone's URL normalization staying on | Holds on the live zone (checked 2026-11-26) | — | CWE-863 | — |
| H5-1 | The Access application does not pin identity providers | Holds on the live organization (checked 2026-11-26) | — | CWE-287 | — |
| H3-1 | Public site files may be highly compressed, so serving one costs inflate CPU | Rejected: the cost is bounded by the file size limit | — | CWE-409 | — |
| H4-2 | A project's `.htmlgate/config` can suggest a login origin | Accepted (product decision) | — | CWE-451 | — |

### H2-1 — Revocation now stops writes in flight

- **Where:** `src/api.ts` (token check before the body is read); `src/store.ts` `createShare`, `addVersion`, `updateFields`, `setPublic`, `deleteShare`, and `revokeToken` when a token asks (`DELETE /api/tokens/:id`).
- **Preconditions:** someone holds a valid `hg_` token, and that token is revoked (from `/tokens` or by `pnpm run token revoke-all`) while one of their write requests is still running: for most routes, while its body is still uploading.
- **Impact:** that one write still landed after revocation, so emergency containment could be one write short.
- **Root cause:** the token was checked once, at the start of the request; the database statements that commit the write did not re-check it.
- **Fix:** each token-authorized write requires, in the same statement that decides whether it lands, that its token is still unrevoked (`LIVE_TOKEN`). When nothing changed because the token was revoked, the API answers `401`. A token that revokes another token is re-checked the same way. Every other write answer except success or `401` (a missing Share, a bad body, a full Instance, a storage error, the rate limit or a failing rate-limit check, a malformed path) re-checks the token once the answer is built. It answers `401` if the token is now revoked and `503` if the check itself fails, so a revoked token's status code does not reveal which Shares exist or what else went wrong. When that check fails, a live token's failed write also answers `503` instead of its usual error. A write that committed while its token was live stands; if the token is revoked before the answer and the answer then fails, the client can see `401` or `503` for a change that landed. The response time can still differ: a missing Share takes fewer D1 round trips than an existing one. The extra read happens only on failure paths, so the per-route D1 round-trip ceilings are unchanged.
- **Tests and controls:** `test/revoke-in-flight.test.ts` covers the Share write routes over HTTP. With the token revoked while the body uploads, it covers publish and each body-carrying existing-Share write (PUT, PATCH, visibility), plus a missing Share on PATCH and visibility. With the token revoked right after it authenticates, it covers PUT, PATCH, visibility and DELETE for an existing and a missing Share (including empty PUT/PATCH bodies and a storage error on PUT), plus PUT on an existing Share when the Instance is full. It also covers a failed token re-check (`503` for both), and a rate-limited write, a missing write limit, a failing rate-limit check and a malformed path (`401` for a revoked token). Token revocation by a revoked token is checked at Store level. The formal model gains `CONTAINMENT_NO_POST_REVOKE_WRITE`, a code conformance check and a bug replay. `scripts/mutate.mjs` gains nine mutations: one per write predicate, the token-revoke predicate, the `401` answer, the `503` answer when the check fails, and the live empty-PATCH order. For a live token, an empty PATCH is refused with `400` before the Share is looked up, so it answers the same for an existing and a missing Share (covered by a live-token test and its mutation anchor).
- **Residual:** read routes (`GET`) that started before the revocation still answer; they were authorized when they began and change no Share or token state (authenticating the request may update the token's `last_used_at` timestamp before the route runs). The `/tokens` page and Author erase run under a verified Access session per request, not a token, so this predicate does not apply to them.

### H4-1 — The CLI caps a listing's memory

- **Where:** `packages/cli/src/bin.ts` `listShares`; `packages/cli/src/api.ts` `asShare`.
- **Preconditions:** a user runs `htmlgate list` against a hostile or compromised Instance.
- **Impact:** the CLI process could be driven out of memory, because each answer was capped but the 500 pages it may follow were not.
- **Fix:** rows are reduced to the printed fields as they arrive, and the listing stops with `bad_response` (exit 8) once those rows pass 64 Mi characters. Share `metadata` is validated as a flat map of strings before retention so deeply nested objects are rejected with `bad_response` (exit 8) instead of throwing during serialization. The terminal table pads each column to at most 200 characters, so one long title cannot pad every row to its length.
- **Tests and controls:** a stand-in server in `test/cli-safety.test.ts` sends pages that are each under the per-answer cap, and another sends deeply nested Share metadata; both exit 8 (`bad_response`). A third test drives the terminal table through a pseudo-terminal. All fail without their fix (the table case printed about 20 MB for 301 rows) and pass with it. There are three new mutation anchors.

### Deployment checks and decisions

The first two depend on deployment facts outside the repository. On 2026-11-26 the Operator's live zone and Zero Trust organization were read (read-only); nothing was probed.

- **H1-1:** the zone's **Rules → Settings → Normalize incoming URLs** is on (incoming URLs, Cloudflare normalization). Keep it on for the Instance hostname. Cloudflare documents that normalization runs before Access and Workers. The Worker cannot see the raw path, so it cannot enforce this itself. Every gated people route (`/`, `/tokens`, `/metrics`, `/erase`, `/s/*`) still requires a verified Access JWT for an allowlisted email; Public Shares at `/p/*` and ticketed site files at `/f/*` remain outside Access as designed.
- **H5-1:** the Access application accepts every provider the organization enables. Each one proves the user owns the email address: a one-time PIN sent to the address, Cloudflare sign-in limited to the account's members, and Google. Pin the application to a chosen provider before adding one that does not verify email, such as a generic OIDC or SAML provider.
- **H3-1:** serving a compressed site file costs inflate CPU bounded by both the file's unzipped size (`SITE_LIMITS.fileBytes`, 5 MiB) and the compressed archive's size (`SITE_LIMITS.zipBytes`, 10 MiB), whatever the compression ratio. Measured with the same `DecompressionStream("deflate-raw")` API in Node 26 (not workerd), a 5 MiB file took a median of 3.4 ms of CPU at a 1,026:1 ratio, 3.6 ms at 411:1 and 4.0 ms stored incompressible. A ratio cap would not lower that cost, so none is added.
- **H4-2:** kept as it is. The CLI sends a token only to the origin it was saved for (or to the origin paired with `HTMLGATE_URL` when `HTMLGATE_TOKEN` is set in the environment). When a project's config names an origin for which the user has no saved credential, the CLI stops with "Not signed in to <origin> (from .htmlgate/config)", which names both the origin and where it came from, and signing in there takes the user's own `htmlgate login`.

## Hardening notes (not vulnerabilities)

Each of these was reviewed and judged not to cross a trust boundary today. They are listed so that a future change does not quietly turn one into a finding.

- Allowlist email comparison trims and lowercases with JavaScript `toLowerCase()` without Unicode normalization (NFC/NFKC) or locale-specific case folding. (Superseded by P-16 on 2026-11-27: the fold is now ASCII-only.)
- Access JWTs have no upper bound on `iat` beyond `exp`.
- Site files are served without re-checking CRC on every read; they were verified at upload.
- `useToken` sends its `last_used_at` update in the same batch as the lookup, so an unknown token still costs a D1 write batch (one that changes no row).
- `WRITE_LIMIT` is enforced per Cloudflare location, not globally.
- Minimal tombstones of expired Shares stay until the Author erases them; the storage report counts them.
- CI installs pnpm and a Chrome build without hash pinning, and the repository has no CODEOWNERS or dependency-update configuration.

## Scans

See [COVERAGE.md](COVERAGE.md#scans). Scan results before and after are the same: the only secret-like strings are dummy test fixtures and one git-ignored local file that was never committed.
