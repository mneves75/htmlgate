# Changelog

All notable changes to htmlgate. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.10.2] - 2027-01-02

Hot-path performance and root-cause fixes across the Worker, storage layer, ZIP pipeline, and CLI. There is no migration.

### Changed

- **Faster publishing and serving across Worker, D1, R2, and CLI.**
  - Removed one D1 round trip per CAS blob upload, CAS site publish/update, named-key publish, version diff, and share clone; switched CAS site-file lookups from `json_each` scans to B-tree primary-key joins on `version_blobs` and `blobs`.
  - Replaced the per-character JSON shape scan and double UTF-8 encode with a single-pass `indexOf`-accelerated scan and direct byte upload.
  - Verified guest and allowlist Access JWTs in a single RS256 pass on `/s/*`, parallelized capability-chain Ed25519 verification with a bounded key cache, and removed redundant `sha256` buffer copies.
  - Accelerated ZIP verification and export with aligned slice-by-16 CRC-32, bounded parallel deflate checks, and bounded 6-file / 8 MiB read-ahead streaming with cancellation cleanup; pre-checked ZIP length before starting R2 reads.
  - Parallelized CLI folder scanning, switched to async gzip with incompressible-file skipping, and cached parsed CLI capability signing state.
  - Skipped unused `tagsInUse` and total-view SQL queries on board updates that do not render them, and compressed `application/wasm` responses.

### Fixed

- Rejected malformed `?o=` query values before issuing speculative R2 reads and cancelled unused early R2 streams on mismatch, 404, 304, redirect, or error.
- Matched `Accept-Encoding` tokens exactly and case-insensitively (including uppercase `Q=0` rejections) so substring codings such as `brotli` are not mistaken for `br`.

## [0.10.1] - 2026-12-31

For the Operator's commands and the CLI from Homebrew. The Worker is that of 0.10.0 with another version number, so an Instance can stay as it is: `git pull` and `pnpm install` bring the commands.

### Changed

- **`pnpm run token revoke-all` also ends your own session with the Cloudflare team.** With that session, a lost device got in again without being asked who it is. Your other Access applications ask you to sign in again too, and Cloudflare can refuse that for a minute. When `authorEmail` is not the deployed Instance's Author, it stops before it ends anything. [The operator's guide](docs/operator.md#when-something-breaks) says what to secure before it, what someone else's lost device needs, and where to look afterwards.
- The CLI from Homebrew starts in about two thirds of the time and takes 28 MB less memory. Node keeps what it compiled, in `~/.cache/htmlgate`.

### Fixed

- **`pnpm run token revoke-all` left the tokens and the open tickets alive.** Cloudflare ends the sign-ins and answers with nothing, and the command took that for a failure and stopped there. Every release since 0.1.19 has that check. It ends all of them now, each even when another fails.
- `pnpm run storage:inventory` stopped with "R2 inventory is missing pagination metadata." It reads the whole bucket again.

Older releases: [CHANGELOG at 0.10.1](https://github.com/mneves75/htmlgate/blob/v0.10.1/CHANGELOG.md).
