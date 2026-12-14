-- One calibration for the entire installation. Preserve the latest customized
-- song's calibration when upgrading. Individual song fields are now legacy.
CREATE TABLE light_timing (
  id TEXT PRIMARY KEY CHECK (id = 'global'),
  music_offset_ms INTEGER NOT NULL DEFAULT 0 CHECK (music_offset_ms BETWEEN -2000 AND 2000),
  lights_offset_ms INTEGER NOT NULL DEFAULT 0 CHECK (lights_offset_ms BETWEEN -2000 AND 2000),
  channel_offsets_json TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0,0]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO light_timing (id, music_offset_ms, lights_offset_ms, channel_offsets_json)
SELECT 'global', music_offset_ms, lights_offset_ms, channel_offsets_json
FROM shows
WHERE music_offset_ms != 0 OR lights_offset_ms != 0
   OR EXISTS (SELECT 1 FROM json_each(shows.channel_offsets_json) WHERE value != 0)
ORDER BY updated_at DESC, id ASC
LIMIT 1;

INSERT OR IGNORE INTO light_timing (id) VALUES ('global');
