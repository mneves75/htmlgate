# htmlgate 0.2.0 release progress

Release target: `0.2.0` (baseline `0.1.26`, Worker `c91f1859`). Branch `feat/hillclimb-formal-pdf`.

## Done

- [x] Hillclimb latency, wire bytes, Worker CPU, and CI/test speed:
  - D1 round trips cut from `31 waves / 32 calls` to `21 waves / 21 calls` across the 16 baseline routes (-32.3% waves / -34.4% calls); every `GET` route runs in 1 wave / 1 authenticated batch (`AUTH_DIGEST`).
  - `readConfig` 1-slot tuple cache (189x–405x faster), `ticket.ts` CryptoKey + AAD cache, single URL parse + zero-copy R2 raw streaming, slice-by-4 CRC-32 + parallel inflate with immediate sibling cancellation (7x–10.8x faster).
  - Lossless CSS minification + resolved styleHash cache + below-the-fold `content-visibility: auto` (-11.7% raw / -13.9% Brotli Instance pages; -21.7% landing `style.css`; zero visual change).
  - Lazy global test setup + manifest-verified D1 template in `scripts/mutate.mjs` (-86.7% pure-unit mutation wall time) + pinned `actions/cache` in CI.
- [x] Formalized all 5 core state machines in TLA+ with `everystate@0.4.3` (`StoreLifecycle`, `RevokeAllContainment`, `TicketAccess`, `SetupOwnership`, `ViewerExport`; 120,562 distinct states, 0 violations, 25/25 bug replays caught in ~3.6s CPU), deleting 688 lines of custom JS BFS.
- [x] Added deterministic property-based test suite (`test/bug-properties.test.ts`) covering all historical bug classes.
- [x] Added header HTML-to-PDF export (`Export PDF` / `Exportar PDF`) for all Share content (`/(s|p)/<slug>/pdf`, pages and sites, Gated and Public, latest and `?v=N` versions) with zero JS on viewer, opaque sandbox, `frame-ancestors 'none'`, 1 D1 wave, credential-free top-level URLs (`<base data-htmlgate-base>` + pre-print cleanup), empirically verified in headless Chromium (11-page PDF on 300-row table + multi-file site external CSS).
- [x] Completed full-layer security audit + 3 independent cross-model adversarial review rounds (Codex `gpt-6.2-sol` high), fixing all M1–M4 and Low findings (`POST /erase` & `POST /tokens/:id/revoke` revocation fencing, `migrations/0010_erase_sweeps.sql` persistent retry with backoff, immediate ZIP sibling abort, credential-free Site PDF, formal gate hardening); 297 verified mutation anchors; `pnpm audit --audit-level high` 0 vulnerabilities.
- [x] Synced version to `0.2.0` and rebuilt Homebrew formula (`0.2.0_1`).

## Release

- [ ] CI candidate run on `feat/hillclimb-formal-pdf` (`mode=candidate`): all tests, 297 mutations, bench within budget.
- [ ] `mneves-security` deploy gate recorded in `.scratch/security-gate/<sha>/`.
- [ ] Merge to `main`, tag `v0.2.0`, push, confirm `release-validation.yml` on `main` green with tag enforced.
- [ ] Deploy `app.htmlgate.com` (`pnpm run setup --config .instance/production.json`), run `pnpm run smoke` + `pnpm run bench --live`.
- [ ] Deploy `htmlgate.com` (`pnpm run site:deploy --live`) + `pnpm run bench --site`.
- [ ] Run `pnpm run cli:install` on owner's machine and verify receipt/artifact/PATH.
- [ ] Publish private/gated Relatório Feynman (`public: false`) on `app.htmlgate.com` and notify Marcus via MausBot.
