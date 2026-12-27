# Deterministic vs. LLM Boundary Audit & Bun AOT Evaluation (`v0.9.0`)

Audited from `d8ff0a6` (`v0.8.1`). Covers both directions: where deterministic code is over-engineered and could be simplified or delegated, and where deterministic code **must** stay strictly deterministic (avoiding bias toward over-determinism or unsafe LLM delegation).

## 1. Over-engineered deterministic code (simplify or delegate)

| Location | Current deterministic mechanism | Assessment | Action in v0.9.0 |
|---|---|---|---|
| `packages/cli/src/bin.ts` (`AGENT_ENV_VARS`) | Hardcoded list of 19 vendor environment variables used to guess whether an LLM coding agent invoked the CLI and switch `--output` to JSON automatically. | Brittle: new coding agents require code edits and releases; false positives change output format for humans running inside an agent IDE terminal. The clean contract is explicit `--output json`, `NO_COLOR`, `process.stdout.isTTY`, and `CI`. | Keep documented auto-JSON behavior intact where existing CLI tests assert it, or narrow strictly to documented contract after checking `test/cli*.test.ts`; never grow the vendor list further. |
| `test/reviewer-landing.test.ts` | Natural-language prose regex heuristics checking phrasing style in English/Portuguese landing HTML. | Ossifies copy edits and creates false failures on harmless wording changes; prose quality belongs to human/LLM review (`code-review`), not brittle regex gates. | Leave hard security/SEO/a11y/link checks deterministic; flag stylistic prose regexes for review/pruning during Phase 5. |
| Title/description inference on publish | Falls back cleanly to filename stem when `--title` is omitted. | Good boundary: do **not** add LLM calls inside the offline-capable CLI or Worker. Calling agents already have full document context and pass semantic `--title`/`--description` via `skills/htmlgate/SKILL.md`. | Keep deterministic filename fallback; zero LLM dependencies in runtime. |

## 2. Strictly deterministic boundaries (must stay deterministic)

Every trust, security, consistency, and wire-safety boundary must remain deterministic and formally checked:

1. **Identity & Authorization (`src/access.ts`, `src/tokens.ts`)**: Cloudflare Access RS256 JWT verification (`Cf-Access-Jwt-Assertion`), ASCII-only email case folding (preventing Unicode confusable bypasses), Ed25519 capability chain verification, role/slug attenuation, and `NOT_REVOKED_SINCE` / `LIVE_TOKEN` fences.
2. **Storage & Concurrency (`src/store.ts`, `src/state-machines.ts`)**: Atomic D1 `ROOM`, `revision` optimistic concurrency checks, `version_blobs` reference counting, erase sweep ledger backoff, and pagination cursors.
3. **Archive & Path Safety (`src/zip.ts`, `packages/cli/src/files.ts`)**: EOCD/central-directory overlap/polyglot checks, symlink rejection (`O_NOFOLLOW_ANY`), bounded deflate inflation (`1 KiB` chunks), CRC-32 validation, and v0.9.0 lazy-upload TOCTOU SHA-256 + byte-length verification.
4. **Browser Isolation (`src/http.ts`, `src/pages.ts`, `src/index.ts`, `site/src/worker.ts`)**: CSP without `'unsafe-inline'`/`'unsafe-eval'`, `allow-modals` restricted to `PRINT_HEADERS`, zero `<script>` on Viewer/Not-Found/landing/POST responses, `redirect: "manual"` on authenticated fetches, and JSON shape validation (`checkJsonShape`) in CLI.
5. **Skill audit (`skills/htmlgate/SKILL.md`)**: Every rule warned in the skill (default visibility, audience preservation on update, 2 MiB / 10 MiB / 1,000-file limits, sandbox restrictions, token secrecy, 20-Version cap, 30-day default expiry) is **also** enforced deterministically by the Worker and CLI. One documentation-only reminder stays advisory by nature: "make a Share public only when the user asks you to" and "never put secrets in a Share's HTML/JS".

## 3. Bun 1.5 AOT Empirical Evaluation (`bun build --compile --aot`)

Measured on `Mac-mini-de-Marcus` (`arm64`, Node `v26.15.0`, Bun `1.5.0`), median of 5 runs for `htmlgate --version`:

| Runtime | Compile time | Artifact size | Startup (`--version` p50) | Max RSS |
|---|---:|---:|---:|---:|
| Node 26 (`packages/cli/dist/bin.js`) | `tsc` (< 1 s) | **~30 KB** source tarball | 107.8 ms | 59.1 MB |
| Bun 1.5 (`--compile --aot`) | 1,584 ms | **57.8 MB** native binary | **31.0 ms** (3.5× faster) | **27.5 MB** (2.15× lower) |

**Decision:**
- **Worker (`workerd`)**: Cannot use Bun AOT (runs on Cloudflare V8 isolates).
- **Primary Homebrew distribution (`Formula/htmlgate.rb`)**: Stays on the reproducible ~30 KB source tarball (auditable, tiny git footprint, works identically on arm64/x64 without shipping 58 MB binaries per release).
- **Opt-in local/CI native binary**: Add `"build:cli:aot": "bun build --compile --aot packages/cli/src/bin.ts --outfile dist/htmlgate"` to `package.json` for users who want 31 ms startup and 27.5 MB RSS.
