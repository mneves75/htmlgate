ALTER TABLE shares ADD COLUMN read_scope TEXT CHECK (read_scope IN ('private', 'restricted'));
ALTER TABLE shares ADD COLUMN recipient_emails TEXT NOT NULL DEFAULT '[]';
