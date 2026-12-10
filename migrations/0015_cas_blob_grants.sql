-- Per-scope CAS upload proofs so restricted tokens cannot mount out-of-scope author blobs by digest+size.
CREATE TABLE IF NOT EXISTS blob_grants (
  author TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (author, scope_key, sha256)
);
CREATE INDEX IF NOT EXISTS idx_blob_grants_sha ON blob_grants (author, sha256);
