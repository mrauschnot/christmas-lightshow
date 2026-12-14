ALTER TABLE queue_entries ADD COLUMN queued_by_email TEXT;
CREATE TABLE play_history (
  id TEXT PRIMARY KEY,
  show_id TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  played_at TEXT NOT NULL,
  queue_entry_id TEXT,
  source TEXT NOT NULL CHECK (source IN ('guest', 'user', 'automatic', 'direct')),
  user_id TEXT,
  user_email TEXT
);
CREATE INDEX idx_play_history_time ON play_history (played_at DESC, id DESC);
CREATE INDEX idx_play_history_song_time ON play_history (show_id, played_at DESC, id DESC);
