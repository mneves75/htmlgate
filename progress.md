# Per-Share access and tags

The candidate adds editable key/value tags and per-Share Public, Private and Restricted audiences. Existing Gated Shares retain Instance-wide admission. PR [#59](https://github.com/mneves75/htmlgate/pull/59) holds the integration.

At `56a3479`, 1,502 candidate tests and ten pre-tag formula checks passed. The audience model explored 168,168 distinct states. Two additional focused mutation controls now detect lost Restricted access and unintended loss of saved recipients. Full mutation CI, independent acceptance and the staged Access identity matrix remain release gates. The security record requires resolving SEC-02 and approving a recovery path that enforces migration 0012. See [tests.json](tests.json) for the verification snapshot.

The integrated landing and CLI changes come from [#60](https://github.com/mneves75/htmlgate/pull/60) and [#61](https://github.com/mneves75/htmlgate/pull/61). The optional film section defers poster transfer during the FAQ flow. The CLI bounds directory enumeration before ZIP creation. Both locale pages and the expanded video controls passed the browser and accessibility checks.

## Previous release

### htmlgate 0.3.0 release progress

Release target: `0.3.0` (baseline `0.2.0`, `306240f`). Branch `feat/overhaul-v030`.

## Done

- [x] **Track A — Performance & D1/R2 Infrastructure Redesign:**
  - Added 7 covering & quota expression indexes (`migrations/0011_perf_indexes.sql`), eliminating all temp B-trees and full table scans on `trash`, `tokens`, `shares`, and `ROOM` quota sums.
  - Replaced `json_each(v.files)` with bound `json_extract(v.files, ?2)` in `Store.siteFile` (15%–52% faster in isolated SQLite A/B probes).
  - Batched D1 round trips on `GET /api/shares/:slug/versions/:n` (3->1 D1), `/zip` page 404 (3 D1/1 R2 -> 1 D1/0 R2), `POST /erase` step 1 (3->1 D1) & step 2 (7->3 D1), `POST /tokens/:id/revoke` (2->1 D1), `POST /tokens` (2->1 D1), and `GET /?erased=` (2->1 D1).
- [x] **Track B — Explicit State Machines & Formal Verification:**
  - Added `src/state-machines.ts` (`ApiWriteLifecycle`, `ZipInflateBatch`, `EraseSweepLifecycle`, `EraseWorkflow`), wired `ZipInflateBatch` in `src/zip.ts` and `decideEraseShareOutcome` in `src/store.ts`, and expanded `everystate` TLA+ verification to 8 models (179,592 distinct states, 0 violations, 36/36 bug replays caught).
- [x] **Track C — Historical Bug-to-Property Tests:**
  - Added `test/bug-properties-extended.test.ts` (9 deterministic seeded property suites covering historical bug classes).
- [x] **Track D — Aggressive Simplification:**
  - Simplified CLI exit code map (`errors.ts` cyc 38->3), API response/command boilerplate, stream chunk helpers, hex encoding, and private atomic script writes; pruned dead internal exports.
- [x] **Track E — Modern Web & Visual Parity:**
  - Per-page CSS slicing + per-bundle CSP SHA-256 caching in `src/pages.ts` (-37.6% raw / -43.7% Brotli across Instance pages, 0 WCAG 2.2 AA axe violations), lazy below-the-fold landing `<video>`, and cached landing Worker headers.
- [x] **Track F — CI Pipeline Acceleration:**
  - Parallel 6-shard mutation gate (`scripts/mutate.mjs --shard`, `.github/workflows/release-validation.yml`) and selective single-suite test setup (-69% single-mutation wall time).
- [x] **Independent Adversarial Review & Full-Stack Security Audit:**
  - Two fresh-context Codex `gpt-6.2-sol` (`high`) passes (interrogate + 12-area security audit), remediating all P1/P2/Low/hardening findings (`scripts/perf/edge.mjs` error redaction, `scripts/setup.mjs` redirect userinfo rejection, `scheduled()` bounded 1-pass erase-sweep drain staying under Workers Free's 50-query cap, candidate CI archive parity, `docs/privacy.md` updates); 301 verified mutation anchors; `pnpm audit --audit-level moderate` 0 vulnerabilities; `gitleaks` 0 real secrets.
- [x] Synced version to `0.3.0` and rebuilt deterministic Homebrew CLI archive & formula (`0.3.0_1`).

## Release

- [ ] CI candidate run on `feat/overhaul-v030` (`mode=candidate`): all tests, 300 mutations across 6 shards, isolated `macos-15` bench within budget.
- [ ] Staging deploy & live verification (zero Cron Triggers, smoke + live bench + landing preview bench).
- [ ] Exact-commit `mneves-security` and `mneves-production-readiness` gates recorded in `.scratch/security-gate/<sha>/` and `.scratch/readiness/<sha>/`.
- [ ] Owner production cutover decision packet (exact SHA, `v0.3.0` tag, `SEC-02` MFA status/waiver choice, rollback plan).
