# Cloudflare Artifacts GA (2026-12) & Platform Architecture Analysis for htmlgate

Researched: `2026-12-10` from primary Cloudflare documentation (`developers.cloudflare.com` / `blog.cloudflare.com`) and empirical benchmarks on `htmlgate` `v0.5.4` (`Node v26.15.0`).

## 1. Executive Summary & Architectural Verdict

1. **Keep `htmlgate` strictly static on D1 + R2 (+ opt-in Workers Cache).** Do NOT adopt Cloudflare Artifacts as a storage backend and do NOT add Dynamic Workers server-side SSR. Artifacts storage costs `$0.50/GB-mo` and `$0.15/1k ops` (`27x–33x` R2 storage at `$0.015–$0.0185/GB-mo` and `33x–66x` R2 writes at `$4.50/1M`), provides zero direct file-write RPC, and forces Git push/packfile transport for single-HTML publishes.
2. **Adopt five architectural upgrades inspired by Artifacts GA + Workers Cache natively on D1 + R2:**
   - **Scoped & Offline-Attenuatable Ed25519 Capability Tokens:** D1 stores scoped root token policies (`full | publisher | slug_writer`, `expires_at`, `share_slug`, `max_expiry_days`, `allow_public_write`) and only the Ed25519 root public key (zero private keys in D1), paired with cryptographic anti-truncation leaf proof and instant D1 root revocation.
   - **Author-Scoped CAS on R2 (`blobs` + `version_blobs`):** Deterministic delta checks (`blobs/check`), single-blob uploads (`blobs/:sha256`), transactional D1 ref-counting, zero-copy Share cloning (`POST /api/shares/:slug/clone`), and 1-query SQL version diffs (`GET /api/shares/:slug/diff`), alongside existing `page` and `site` ZIPs.
   - **Atomic Named-Key Upsert (`PUT /api/shares/by-key/:key`) + `If-Match` + Bounded Raw `text/html`:** Eliminates list-then-PUT agent races and duplicate Share accidents, skips JSON 6x escaping on HTML bodies, and enables optimistic concurrency (`412 Precondition Failed` + immediate `dueNow` reservation reclamation).
   - **Opt-In `BodyCache` `WorkerEntrypoint` via Nov 2026 Workers Cache + Creation-Time D1/R2 Placement:** Preserves `0 ms` D1-first Access/Allowlist/expiry/revocation auth while caching immutable R2 body bytes via `ctx.exports.BodyCache`, tagged with `Cache-Tag: share-<slug>` for purge on erase.
   - **Optional Dedicated `contentDomain`:** Isolates untrusted Share assets (`/f/*`, `/p/*`) onto a cookie-free hostname when configured, refusing control-plane routes on that hostname while preserving single-domain backward compatibility.

## 2. Primary Source Facts vs. Stale Assumptions

| Surface | Verified Fact (`2026-12-10`) | Source |
|---|---|---|
| **Cloudflare Artifacts GA** | 1 DO + SQLite + TS Git (`gitty-js`); no direct REST/RPC file-write; Free: 100 MB, 32 MB/repo, 1k ops/d, 1k repos; Paid: `$0.50/GB-mo`, `$0.15/1k ops` (`100:1` reads, `5:1` tokens); planned `$0.01/repo/mo` past 100k; async `202` delete; local simulator needs `wrangler >= 4.163.0` + `git >= 2.32` | `/artifacts/`, `/artifacts/platform/pricing/`, `/artifacts/platform/limits/`, `/artifacts/api/workers-binding/`, `blog.cloudflare.com/scaling-artifacts-to-40-million-repos/` |
| **R2 Standard Pricing** | `$0.015/GB-mo` through 2026 -> **`$0.0185/GB-mo`** (`2027-01-01` new subs, `2027-03-15` existing); 10 GB-mo, 1M Class A (`$4.50/1M`), 10M Class B (`$0.36/1M`) free | `/r2/pricing/` (`2026-12-08`) |
| **Workers Cache GA** | Per-entrypoint `exports` caching (`wrangler >= 4.107.0`); `ctx.exports.<Entrypoint>.fetch()` + `ctx.props`; `ctx.cache.purge({ tags })`; omits `Cookie`; default caches HTTP `200` for `2h` if `Cache-Control` omitted; +1 Worker request charge per call (`$0.30/1M` vs Free `100k/day`) | `/workers/cache/`, `/workers/cache/configuration/`, `/workers/cache/purge/`, `/workers/cache/cache-keys/`, `/workers/cache/limitations/` (`2026-11-28`) |
| **Data Locations** | Zero `sam` region across D1 (`2026-12-08`), R2 (`2026-12-08`), DO (`2026-06-26`); DO `sam` spawns in `enam`; Brazil warm RTT baseline: D1 `~167 ms` + R2 `~160 ms` (`docs/operator.md`) | `/d1/configuration/data-location/`, `/r2/reference/data-location/`, `/durable-objects/reference/data-location/` |
| **R2 Lifecycles** | Eventual 24h lag + no atomic R2 rename; cannot replace synchronous D1 `trash` reservation ledger | `/r2/buckets/object-lifecycles/` (`2026-12-08`) |

## 3. Empirical Falsification Micro-Benchmarks (`Node v26.15.0`)

Measured directly with `.scratch/bench-probes/probe.mjs` on 2026-12-10 before finalizing implementation:

1. **Web Crypto Ed25519 Primitives:**
   - PKCS#8 private key length: `48 B` (`16 B` RFC 8410 header + `32 B` seed).
   - SPKI public key length: `44 B` (`12 B` prefix + `32 B` raw key); JWK `x`/`d` both `32 B`.
   - `importKey("raw")` + `importKey("pkcs8")` + `sign` + `verify`: verified working (`ok: true`).
2. **2 MiB HTML Payload Serialization (`2,166,041 B` UTF-8):**
   - JSON escape/stringify size: `2,280,052 B` (`+114,011 B` / `+5.3%` on structured HTML; up to `6x` worst case for unescaped control bytes).
   - JSON stringify + parse + UTF-8 encode mean: `5.93 ms` host CPU; raw bytes SHA-256 mean: `2.48 ms` (significant savings inside Workers Free `10 ms` CPU ceiling).
3. **10 MiB ZIP CRC-32 vs SHA-256 (`10,485,760 B`):**
   - Stored CRC-32 pass: `0.45 ms`; full SHA-256 pass: `7.69 ms`.
   - Note: stored ZIP scanning is fast once uploaded, whereas CAS eliminates redundant re-uploads altogether across revisions.
4. **5-Version Multi-File Report CAS Dedup Simulation:**
   - Re-publishing shared assets (`575 KB` CSS/JS/font/SVG + `65 KB` changing HTML) across 5 versions:
     - Un-deduplicated ZIP total: `3,200,000 B`.
     - Author-scoped CAS unique storage: `900,000 B` (**`71.9%` storage & upload reduction**).

## 4. Security Architecture & Failure Modes

1. **Scoped & Attenuatable Tokens (`P0`):**
   - `publisher` / `slug_writer` tokens denied public publishing (`allow_public_write = 0`) MUST ALSO be prevented from pushing new Versions onto an **already-Public Share** (or one publicized mid-upload) via a commit-time SQL fence `AND (public = 0 OR ?)` in `Store.addVersion`.
   - Token `expires_at` MUST be evaluated on D1's `CLOCK` in both `AUTH_DIGEST` (prefetched reads) AND `LIVE_TOKEN` (commit-time writes and non-ok `tokenLive()` rechecks), so an expired token never leaks failure causes (`404`/`413`/`429`) instead of `401`.
   - Out-of-scope slug requests by `slug_writer` or foreign-Share requests by `publisher` MUST return `404 not_found` identically to missing Shares (no slug-existence oracle); `listShares` scopes BOTH `COUNT(*)` and rows.
   - Offline Ed25519 capability tokens (`hgcap1d.` local delegatable secret, `hgcap1p.` per-request PoP, `hgcap1b.` sealed bearer) require a terminal-key signature over the entire chain and strictly intersect caveats (`full > publisher > slug_writer`, pinned `share_slug`, `min(expires_at)`, `min(max_expiry_days)`, `&& allowPublicWrite`). Root revocation or expiry in D1 invalidates every attenuated child token on the next request (`0` extra D1 waves).
2. **Author-Scoped CAS Isolation & Ref-Counting:**
   - Only the owning Author (`blobs` keyed by `(author, sha256)`) deduplicates blobs; `blobs/check` for scoped tokens (`publisher`/`slug_writer`) only reveals `present` for blobs already reachable by Shares in that token's own visibility scope (preventing cross-share hash probing).
   - Ref-counts update atomically in the D1 `batch()` alongside `versions` insertion/pruning, moving orphaned `ref_count <= 0` blobs to `trash` only after zero live references remain (formally verified by `CasBlobLifecycle.tla`).
3. **Named-Key Upsert Concurrency Trap:**
   - Never use SQLite `CLOCK` in a partial unique index `WHERE` clause (an expired Share whose cron has not run would block rebinding). Store `(author, publish_key, slug)` in `share_keys`, atomically verify liveness of target `slug`, and on missing/deleted/expired targets allocate a **fresh slug** before replacing `share_keys` (because `eraseBodies` sweeps `bodies/<slug>/`).
4. **Workers Cache Behind Access Caveat:**
   - Gateway entrypoint MUST set `"cache": { "enabled": false }`. Caching stays strictly opt-in behind `BODY_CACHE_ENABLED = "1"` and `ctx.exports.BodyCache`, invoked ONLY after D1 auth + liveness checks pass, stripping `Cookie`/`Authorization` headers. Verify real `Cf-Cache-Status: HIT` on a live staging Worker behind Cloudflare Access before enabling in production (per `docs/operator.md`).

## 5. Falsification Criteria & 5-Year Hindsight

- **What demonstrates correctness:** Zero D1 wave increases on all budgeted routes (`test/roundtrips.test.ts`), 100% killed mutations across all original + new security anchors (`pnpm run mutate`), formal TLA+ invariant proofs for token scoping and CAS ref-counting (`formal/verify.ts`), real Miniflare E2E tests for Ed25519 attenuation/races/CAS/`If-Match`/`contentDomain`, and `CLS === 0` + responsive mobile checks in headless Chromium.
- **What would falsify:** Any increase in critical-path D1 round trips, any capability chain truncation/widening bypass, any mid-flight write landing on a revoked/expired/publicized Share, any dangling `version_blobs` reference after erase/prune/expiry, or `BodyCache` bypassing `Cache-Control` on gateway routes.
- **Five-year perspective:** Keeping R2 + D1 as the system of record rather than coupling `htmlgate`'s security/expiry model to Artifacts' DO-per-repo pricing makes storage costs ~30x lower, keeps every mutation transactionally verifiable in one SQLite ledger, and cleanly separates capability cryptography from storage transport.
