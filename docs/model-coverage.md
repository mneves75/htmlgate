# State machines and regression coverage

Run `pnpm run verify:model` to check every configured invariant with [Everystate](https://github.com/mattzcarey/everystate) and require each deliberately faulty model to violate its named invariant. Run `pnpm exec vitest run test/formal-verification.test.ts test/bug-properties.test.ts test/bug-properties-extended.test.ts test/board-properties.test.ts` to exercise the corresponding code and historical input families.

## What the checks establish

The 18 specifications in [formal/tla](../formal/tla) are verified with [Everystate](https://github.com/mattzcarey/everystate) alongside 4 executable `tla-ts` TypeScript models in `formal/tla-ts/` (`ShareSettingsClient`, `BoardRequest`, `BodyCacheLifecycle`, `CasUploadNegotiation`). Each `.cfg` selects the bounds and checks for its `.tla`. The 76 negative controls in [verify.ts](../formal/verify.ts) include both historical regressions and hypothetical mistakes. A replay establishes that a model detects the specified mistake. It does not establish that an implementation is equivalent to the model.

The checker explores finite reachable states with deadlock detection disabled. Several flows end at a response with no next action. These checks establish bounded safety. They do not prove liveness, arbitrary concurrency or performance. Source checks cover selected code paths. Browser tests, SQLite tests and generated requests exercise additional behavior.

| Model | Transitions | Obligations |
| --- | --- | --- |
| StoreLifecycle | Reserve → upload → commit or abandon. Expire, erase and collect concurrently | Live versions retain bodies, usage stays bounded and newer trash entries survive stale collectors |
| CasBlobLifecycle | Lease → commit → clone → drop references → collect | No referenced blob disappears and leases survive unrelated decrements |
| EraseSweepLifecycle | Enqueue → attempt → clear or back off → retry | A failed sweep retains work and permits other due work |
| ZipInflateAbort | Register readers → read → finish or abort → release | No leaked lock or lost error |
| InventoryPagination | Read a page → finish, advance or refuse incomplete data | A report needs a terminal page. Each continuation cursor must be new. The model has two cursor values and 12 reachable states |
| ApiWriteLifecycle | Check limit → route → recheck failures → respond | A failed recheck cannot silently succeed. Cleanup follows executed routes. Successful and unauthorized responses finish without another lookup |
| RevokeAllContainment | Start write, mint or erase → revoke → finish | Pre-revocation operations cannot commit past the fence |
| TokenScopeEnforcement | Issue → restrict → evaluate → expire or revoke | Restrictions cannot widen across the modeled chain |
| TicketAccess | Check ticket or public path → serve, redirect or reject | File delivery requires a live Share and valid audience |
| AudienceLifecycle | Issue ticket → change readership, lifetime or version → read | Current audience and original version govern the read |
| ShareSettingsConcurrency | Load → edit → save, conflict, stale or missing | Access edits require current revisions. Tags preserve visibility |
| ViewerExport | Pick route and reader → serve or reject | Viewer, file and print routes retain distinct rendering rules |
| SetupOwnership | Verify storage → migrate → bootstrap closed → configure → serve | Serving requires verified resources and prerequisites |
| UiAssetDelivery | Check validators → not modified, headers only or body | A matching validator gives 304. Only an unmatched GET returns the asset body |
| BoardRequest | Choose a page → reuse or load → settle, retry once or fail. A new choice supersedes any pending request | Late success and failure cannot replace the current result. Failure preserves the last successful page. 401/session expiry clears private state without retrying |
| ShareSettingsClient | Load → edit → save or reload → settle, conflict, stale or 401 | 401 clears private recipients and tags without retrying; `stale_sign_in` on reload stays distinct from generic errors |
| BodyCacheLifecycle | Auth check → cache lookup/populate → erase/revoke purge | Cache never bypasses auth and never serves stale or erased bodies |
| CasUploadNegotiation | Scan → check missing → TOCTOU re-read/digest → upload → commit | Never publishes unverified or missing blobs |

BoardRequest explores up to three successive choices, including cache hits and canceled reads that can still finish. It checks the display and request phases in 63 reachable states (204 generated). It abstracts away cache age, abort delivery and elapsed time. The browser tests in `test/ui-app.test.ts` hold a response while changing to both an uncached and a cached selection. The generated cases in `test/board-properties.test.ts` round-trip queries through the Worker parsers. Note that `ShareSettingsClient.tla.ts` and `BoardRequest.tla.ts` invoke the production decision helpers directly, whereas `BodyCacheLifecycle.tla.ts` and `CasUploadNegotiation.tla.ts` model Worker/CLI policies paired with AST conformance checks in `formal/verify.ts` (`readCachedBody`/`purgeShareCache`, `readVerifiedCasBlob`/`prepareCasManifest`).

Examples of bounds include two Share slugs and one retained version in StoreLifecycle, two sessions with five revision values in ShareSettingsConcurrency, and at most two entity tags in UiAssetDelivery. UiAssetDelivery starts after asset lookup. Its four member classes represent a current strong tag, a current weak tag, an unrelated tag and a tag containing a quoted comma and wildcard. Both methods and all 22 input lists per method also run against the Worker. Twenty longer seeded lists per method extend the executable checks. The model treats a quoted tag as one symbol. The Worker tests exercise the parser.

The [regression inventory](historical-regressions.json) maps the 92 non-merge commits with fix-prefixed titles through `d8ff0a6` (v0.8.1) to checks or explicit exclusions. The following table retains the earlier baseline for comparison.

## Fix history through 3c5153f

`git log --no-merges --grep='^fix' --format='%h %s' 3c5153f` identifies 82 commits. The table groups them by primary concern. A commit can contain multiple fixes. A subject search misses fixes in releases, features and reviews. Entries identify the closest check or remaining test scope, without claiming a one-to-one property for every change.

| Area | Commit prefixes | Coverage or remaining scope |
| --- | --- | --- |
| UI and navigation | 3c5153f d1af6b9 546ce06 7f61200 1bd3d39 131ac6c e891cd0 abe5b2b 0bbec89 e0b7503 f16ea8f | Asset validator matrix and generated viewer markup. Browser checks still own focus, responsive layout, theme contrast and navigation |
| Settings and audience | 9263641 a9e5dc7 2982c6d 043f691 0ed0673 | Audience and settings models, SQLite oracles, settings and erase route tests |
| Expiry and counts | b70d49d b46fab1 | Generated PUT and PATCH around three ceilings, plus SQLite lifecycle sequences |
| Write and revoke races | f9127d9 16f6c76 51738d2 36b3be3 cd6a57e dc3ada7 ddcf5e4 3c2519c e76024d 665282e | Write and revocation models, generated failure outcomes, in-flight tests |
| PDF, ZIP and cleanup | e502b99 d792a48 c739524 70bddeb c1173be 18065f7 6d5b9ee 1a933a1 5278866 | Generated parser inputs, sweep and abort models, scheduled query budget test |
| CLI | 786f0a6 010c35f e836545 531d7cd 9e6df7a 5017a9e | Generated metadata, URLs and table inputs. Folder limits and retry behavior have separate examples |
| Configuration and operator | da00d10 9a0a5ff 4087f39 d14c69f 2515131 dc36650 834271a 7c53132 c5e4d21 0bc2621 | Setup model and generated config cases. Rollout and retry sequences rely on operator tests |
| Mixed audit fixes | 2d247ef 2aa7818 add0338 dcbf814 17a60d6 e747fbf fa76afb | Scope, lifecycle, ZIP and access suites. No single property covers all findings in each audit |
| Social, crawler and copy | be3b779 ae3b6c3 d6794f6 af7ec85 8209a59 | Social and landing fixtures. Editorial statements require review |
| Checks, packaging and release | 6b985f3 6933525 886815a 176a596 f325ae8 d05b46c 1b401b3 6966d09 d079ba1 9a03d4f c392438 6f6db9a 97b945d bf23f70 59f7517 c66b143 a2a2ffc | Typecheck, mutation partition tests, lint, packaging and release tests. No complete model of CI or package installation |

Other unmodeled flows include timed cache eviction, unsaved editor drafts during navigation, overlay focus restoration, Worker cache purge retries and deployment rollback. These remain outside the bounded proof.
