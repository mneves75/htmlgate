# htmlgate

- **Gates**: Run `pnpm run check` (UI parity, lint, formal models, typecheck, oracles, tests). Run `pnpm run mutate` after security/gate/token/limit changes (never concurrently with edits) and `pnpm run bench` after page/route/store changes. Never raise ceilings in `docs/perf/budgets.json`.
- **Deploy**: Deploy an Instance only via `pnpm run setup` (staging uses `"staging": true`, synthetic fixtures, and zero Cron Triggers); deploy `site/` only via `pnpm run site:deploy` (`--live` needs owner OK, after Instance deploy).
- **Public repo**: Keep owner email, Cloudflare account IDs, Zero Trust hosts, and `docs/handoffs/` out of git.
- **Provenance**: `packages/cli` has no upstream; never copy reference server code; keep `packages/cli/LICENSE`.
