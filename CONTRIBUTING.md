# Contributing

```sh
pnpm install
pnpm run check   # the linters, models, types and tests
```

CI runs that on Linux, what a Mac does its own way on macOS, and two slower gates: `pnpm run mutate` plants some 400 faults, one at a time, and expects a test to fail for each, and `pnpm run bench` loads every page. A bug fix brings a test that fails without it.

- One concern per pull request. Say what changed and why.
- After a change in `src/ui/`, run `pnpm run build:ui`. The check tells you if you forget.
- `budgets.json` caps the size of every document and page. A cap only goes down; rules belong in code, a test or a lint.
- Report a vulnerability [privately](SECURITY.md).

## Releases (maintainer)

`pnpm run version:sync <version>` writes the version everywhere. When CI has passed, `git push --atomic origin main v<version>`, then `pnpm run setup` for the Instance, `pnpm run site:deploy --live` for htmlgate.com and `brew update && brew upgrade htmlgate`. `pnpm run site:views` prints the landing's page counts.
