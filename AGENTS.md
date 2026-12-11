# htmlgate

- **Gates**: Run `pnpm run check` (UI parity, lint across 12 models + 56 bug replays, typecheck, 223 oracles, tests). Rebuild CLI (`pnpm run build:cli && pnpm run cli:formula`) after CLI edits, run `pnpm run mutate` (354 anchors) after security/gate/token/limit changes (never concurrently with edits), and `pnpm run bench` after page/route/store changes. Never raise ceilings in `docs/perf/budgets.json` or the landing byte ceilings in `scripts/lint.mjs` (`LANDING_BYTE_CEILINGS`, owner decision D1).
- **Deploy**: Deploy an Instance only via `pnpm run setup` (staging uses `"staging": true`, synthetic fixtures, and zero Cron Triggers); deploy `site/` only via `pnpm run site:deploy` (`--live` needs owner OK, after Instance deploy).
- **Public repo**: Keep owner email, Cloudflare account IDs, Zero Trust hosts, and `docs/handoffs/` out of git.
- **Provenance**: `packages/cli` has no upstream; never copy reference server code; keep `packages/cli/LICENSE`.
