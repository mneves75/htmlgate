-- Persistent retry ledger for R2 prefix sweeps started by POST /erase.
-- Written atomically inside Store.eraseShare() and deleted only after Store.eraseBodies()
-- completes the paginated R2 prefix sweep, so waitUntil() termination or R2 list() errors
-- cannot leave erased objects orphaned in storage indefinitely.
CREATE TABLE IF NOT EXISTS erase_sweeps (
  slug TEXT PRIMARY KEY,
  due_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS erase_sweeps_due_at ON erase_sweeps (due_at);
