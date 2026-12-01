-- Performance indexes for hot queries, sorting, and quota accounting (Track A).
-- Index names intentionally avoid the `shares_` prefix asserted by test/store-share-upgrade.test.ts.
CREATE INDEX IF NOT EXISTS idx_trash_due_at ON trash (due_at);
CREATE INDEX IF NOT EXISTS idx_tokens_author_created ON tokens (author, created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_shares_author_created ON shares (author, deleted_at, created_at DESC, slug, expires_at);
CREATE INDEX IF NOT EXISTS idx_shares_author_updated_slug ON shares (author, deleted_at, updated_at DESC, slug, expires_at);
CREATE INDEX IF NOT EXISTS idx_shares_author_counts ON shares (author, deleted_at, public, expires_at);
CREATE INDEX IF NOT EXISTS idx_versions_cost ON versions (MAX(size + LENGTH(CAST(COALESCE(files, '') AS BLOB)), 20480));
CREATE INDEX IF NOT EXISTS idx_trash_cost ON trash (MAX(size, 20480));
