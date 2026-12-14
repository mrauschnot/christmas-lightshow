CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  audio_key TEXT NOT NULL,
  audio_bytes INTEGER NOT NULL,
  music_offset_ms INTEGER NOT NULL DEFAULT 0,
  lights_offset_ms INTEGER NOT NULL DEFAULT 0,
  program_json TEXT NOT NULL,
  peaks_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_shows_owner_created ON shows (owner_user_id, created_at DESC);
