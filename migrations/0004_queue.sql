CREATE TABLE IF NOT EXISTS queue_entries (
  id TEXT PRIMARY KEY,
  show_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  queued_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_queue_entries_status_position
  ON queue_entries (status, position);
CREATE INDEX IF NOT EXISTS idx_queue_entries_show
  ON queue_entries (show_id);
