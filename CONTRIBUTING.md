# Contributing

```sh
pnpm install
pnpm run check   # the linters, models, types and tests
```

CI runs that on Linux and macOS, plus two slower gates: `pnpm run mutate` breaks the code in every way it was once broken and expects a test to fail, and `pnpm run bench` loads every page. A new bug fix brings a test that fails without it.

- One concern per pull request. Say what changed and why.
- After a change in `src/ui/`, run `pnpm run build:ui`. After one in `packages/cli`, run `pnpm run cli:formula`. The linter tells you if you forget.
- `budgets.json` caps the size of every document and page. A cap only goes down; rules belong in code, a test or a lint.
- Report a vulnerability [privately](SECURITY.md).

## Releases (maintainer)

`pnpm run version:sync <version>` writes the version everywhere and rebuilds the formula. After CI passes on `main`, tag that commit, run `pnpm run setup` for the Instance, then `pnpm run site:deploy --live` for htmlgate.com, then `pnpm run cli:install`. `pnpm run site:views` prints the landing's page counts.
