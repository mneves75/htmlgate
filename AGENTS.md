# htmlgate

- **Gates**: Run `pnpm run check` (UI parity, lint, 18 `everystate` models + 76 negative controls + 4 `tla-ts` models, typecheck, 223 oracles, 90-file tests split into `inproc`/`worker`). Rebuild CLI (`pnpm run build:cli && pnpm run cli:formula`) after CLI edits, run `pnpm run mutate` (356 anchors) after security/gate/token/limit changes (never concurrently with edits), and `pnpm run bench` after page/route/store changes. Use `pnpm run bench --cold` with local Chrome for layout and transfer changes. Add `--extra` for the supplemental states. Never raise ceilings in `docs/perf/budgets.json` or the landing byte ceilings in `scripts/lint.mjs` (`LANDING_BYTE_CEILINGS`, owner decision D1).
- **Deploy**: Deploy an Instance only via `pnpm run setup` (staging uses `"staging": true`, synthetic fixtures, and zero Cron Triggers); deploy `site/` only via `pnpm run site:deploy` (`--live` needs owner OK, after Instance deploy).
- **Public repo**: Keep owner email, Cloudflare account IDs, Zero Trust hosts, and `docs/handoffs/` out of git.
- **Provenance**: `packages/cli` has no upstream; never copy reference server code; keep `packages/cli/LICENSE`.
