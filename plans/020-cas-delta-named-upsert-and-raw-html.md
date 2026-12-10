# Plan 020: Author-Scoped CAS Blobs, Named-Key Upsert, If-Match, Raw text/html, & Orphan Inventory

**Goal:** Cut multi-version multi-file storage and upload bandwidth via content-addressed deduplication while eliminating agent list-then-PUT races, duplicate Shares, and unnecessary JSON serialization.

## Schema (`migrations/0014_cas_and_publish_keys.sql`)
- `blobs(author, sha256, r2_key, size, ref_count, created_at)` (`r2_key` uses `sha256(author).slice(0, 16)` prefix — zero PII).
- `version_blobs(slug, n, path, sha256, size, content_type)` + indexes.
- `share_keys(author, publish_key, slug, updated_at)` for atomic named-key resolution.
- `versions.provenance TEXT` (optional bounded JSON metadata `<= 1 KiB`).

## Endpoints & Store Mechanics
- `POST /api/shares/blobs/check` + `PUT /api/shares/blobs/:sha256` (quota check + `trash` reservation BEFORE `R2.put()`, scoped existence check for restricted tokens to prevent hash-probing oracles).
- Manifest publish (`kind = 'site_cas'`) reusing `src/zip.ts` path/MIME safety rules and serving directly from R2 blob objects alongside legacy `page` and `site` ZIPs.
- `POST /api/shares/:slug/clone` (zero-copy D1 metadata/ref-count clone for `site_cas`; always initializes gated/private visibility).
- `GET /api/shares/:slug/diff?from=<a>&to=<b>` (1-query SQL diff of `version_blobs`).
- `PUT /api/shares/by-key/:key` (atomic live-target resolution; expired/deleted targets always allocate a fresh `slug`).
- `ETag` + `If-Match` on `PUT /api/shares/:slug` and `PUT /api/shares/by-key/:key` (`412 Precondition Failed` + `dueNow` reservation cleanup).
- Bounded `Content-Type: text/html` publish (`MAX_HTML_BYTES = 2 MiB` pre-R2 cap, `X-Htmlgate-Meta` header, still rejecting `public` field).
- Read-only `pnpm run storage:inventory` (`scripts/storage-inventory.mjs`).
- CLI updates: raw `text/html` default for single files, CAS delta directory publish (`--zip` opt-out), `--key`, `--if-match`, `--provenance`, `clone`, and `diff`.

## Verification
- `formal/tla/CasBlobLifecycle.tla` + bug replays in `formal/verify.ts`.
- E2E suites (`test/cas-blobs.test.ts`, `test/named-keys-and-etag.test.ts`, `test/raw-html-and-inventory.test.ts`) + mutation anchors in `scripts/mutate.mjs`.
