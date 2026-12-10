ALTER TABLE tokens ADD COLUMN role TEXT NOT NULL DEFAULT 'full' CHECK (role IN ('full', 'publisher', 'slug_writer'));
ALTER TABLE tokens ADD COLUMN expires_at INTEGER;
ALTER TABLE tokens ADD COLUMN share_slug TEXT;
ALTER TABLE tokens ADD COLUMN max_expiry_days INTEGER;
ALTER TABLE tokens ADD COLUMN allow_public_write INTEGER NOT NULL DEFAULT 0 CHECK (allow_public_write IN (0, 1));
ALTER TABLE tokens ADD COLUMN public_key TEXT;
UPDATE tokens SET allow_public_write = 1 WHERE role = 'full';

ALTER TABLE shares ADD COLUMN created_by_token_id TEXT;
CREATE INDEX IF NOT EXISTS idx_shares_author_token ON shares(author, created_by_token_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tokens_expires_at ON tokens(author, expires_at);
