# Contributing to htmlgate

Thanks for your interest. htmlgate is a self-deployed tool: each Operator runs their own Instance in their own Cloudflare account, so contributions land in the shared code (the Worker, the CLI, the landing, setup and the tests) rather than in any one deployment.

## Before you start

- Keep terminology consistent (`Share`, `Version`, `Site`, `Instance`, `Author`, `Publisher`, `Token`, `Allowlist`); obsolete terms are guarded by `test/share-term.test.ts`.
- Read [AGENTS.md](AGENTS.md) for gates, deployment rules, and provenance constraints; structural invariants are enforced by `scripts/lint.mjs`, `formal/tla/`, and `scripts/mutate.mjs`.
- Node 26 and pnpm (see `packageManager` in `package.json`).

## Develop

```sh
pnpm install
pnpm run typecheck
pnpm run test
```

The full gate is `pnpm run check` (asset parity, lint, formal models, typecheck, oracles and integration tests). Changes to the gate, headers, tokens or limits also need `pnpm run mutate`; changes to a page, route or store read also need `pnpm run bench`.

After changing the directory upload protocol, run `pnpm run build:cli && node scripts/perf/cas-wire.mjs cfabaf2` to compare request and response bodies with the 0.7.1 CLI HTTP client. The benchmark uses a synthetic local server.

For layout or transfer changes, use system Chrome and `pnpm run bench --cold`. It uses local fixtures and records shifts after interaction. Add `--extra` to exercise secondary screens and form submissions. For board changes, run `pnpm exec vitest run test/board-properties.test.ts test/ui-app.test.ts` to exercise query round trips and browser behavior, including delayed replies.

## Pull requests

- Keep changes focused. One concern per PR.
- Run `pnpm run check` before opening a PR and make sure it passes.
- Do not commit `instance.json`, `.instance/`, `.scratch/`, `docs/handoffs/` or `packages/cli/dist/` (see `.gitignore`).
- Never include real tokens, sign-in cookies, email addresses, Cloudflare account ids or Zero Trust team domains.
- Describe what changed and why; link the issue it closes.

## Reporting bugs

Use the bug report template. Include the version or commit you tested, steps to reproduce, and what you expected.

## Security

See [SECURITY.md](SECURITY.md). Report vulnerabilities privately through GitHub's vulnerability reporting, not as a public issue.
