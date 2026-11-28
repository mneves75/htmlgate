# htmlgate 0.1.26 release progress

Release target: `0.1.26` (baseline `0.1.25`, Worker `7e55a509`). Branch `fix/pin-cf-cli`, merged as PR #42.

## Done

- [x] Setup, token and site-deploy run the project's pinned `cf` (`1.0.0-beta.28`, `node_modules/.bin/cf`), never one found on PATH. This closes the 0.1.25 follow-up: setup failed under a global `cf` 0.15.0.
- [x] Revoke-all trusts a new `TICKET_KEY` only from one secret-triggered deployment whose single new version serves 100%.
- [x] Each revoke-all refusal fixture reaches its own safeguard, and the storage-creation `cf` path is tested; mutation anchors 289.
- [x] Version synced to 0.1.26 and the Homebrew formula rebuilt (`0.1.26_1`).

## Release

- [x] `mneves-security` deploy gate on `0365ad6`: WAIVED (SEC-02 until 2026-12-30), independent acceptance PASS (Codex gpt-6.2-sol 6/6, after a test-coverage FAIL on `14c01cb`).
- [x] CI candidate run 46178296868 on `0365ad6`: all 289 planted violations caught, bench within budget.
- [x] Tagged `v0.1.26` on `0365ad6`; merged PR #42 (`58b0192`, same tree); release-validation run 46186705126 on `main` passed with the tag enforced.
- [x] Deployed `58b0192` to app.htmlgate.com with `pnpm run setup` (Worker version `c91f1859`, no migrations, rollback `7e55a509`); live smoke 16/16.
- [x] Landing `--live`: htmlgate.com, `/en/` and www show 0.1.26.
- [x] Staging: no staging Instance exists.
- [ ] `pnpm run cli:install`: Homebrew refuses while `rust` is pinned on the owner's Mac (installed 1.100.0, stable 1.100.1). The installed CLI is still 0.1.25; rerun after the owner unpins `rust`.
- [ ] Bench: no local or `--live` verdict at the current host load; the release-validation bench passed.
