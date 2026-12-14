-- Global playback control: hard stop keeps the house silent until an explicit resume.
CREATE TABLE IF NOT EXISTS playback_control (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  hard_stopped INTEGER NOT NULL DEFAULT 0 CHECK (hard_stopped IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO playback_control (id, hard_stopped) VALUES ('global', 0);
