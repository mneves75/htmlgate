-- Relax versions.kind CHECK to allow 'site_cas' and add bounded provenance JSON column.
DROP INDEX IF EXISTS idx_versions_cost;
CREATE TABLE versions_v14 (
  slug TEXT NOT NULL,
  n INTEGER NOT NULL,
  body_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  token_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'site', 'site_cas')),
  files TEXT,
  provenance TEXT,
  PRIMARY KEY (slug, n)
);
INSERT INTO versions_v14 (slug, n, body_key, size, created_at, token_id, kind, files, provenance)
  SELECT slug, n, body_key, size, created_at, token_id, kind, files, NULL FROM versions;
DROP TABLE versions;
ALTER TABLE versions_v14 RENAME TO versions;
CREATE INDEX IF NOT EXISTS idx_versions_cost ON versions (MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), 20480));

-- Author-scoped content-addressed blobs on R2 (`r2_key` uses `sha256(author).slice(0, 16)` prefix — zero PII).
CREATE TABLE IF NOT EXISTS blobs (
  author TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL CHECK (size >= 0),
  ref_count INTEGER NOT NULL DEFAULT 0 CHECK (ref_count >= 0),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (author, sha256)
);
CREATE INDEX IF NOT EXISTS idx_blobs_author_ref ON blobs (author, ref_count, sha256);

-- Normalized per-version CAS file rows for 1-query SQL diff and ref-count decrements.
CREATE TABLE IF NOT EXISTS version_blobs (
  slug TEXT NOT NULL,
  n INTEGER NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  content_type TEXT NOT NULL,
  PRIMARY KEY (slug, n, path)
);
CREATE INDEX IF NOT EXISTS idx_version_blobs_sha ON version_blobs (sha256, slug, n);

-- Author-scoped named publish keys for atomic PUT /api/shares/by-key/:key idempotent upserts.
CREATE TABLE IF NOT EXISTS share_keys (
  author TEXT NOT NULL,
  publish_key TEXT NOT NULL,
  slug TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (author, publish_key)
);
CREATE INDEX IF NOT EXISTS idx_share_keys_slug ON share_keys (slug);
