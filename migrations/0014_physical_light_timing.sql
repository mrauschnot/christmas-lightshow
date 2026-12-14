-- Audio delay and per-light turn-on lag replace the sign-based offset sliders.
-- The conversion keeps the previous ON edges. A positive per-light offset has
-- no equivalent and becomes a lag of 0. The old columns stay for rollback.
ALTER TABLE light_timing ADD COLUMN audio_delay_ms INTEGER NOT NULL DEFAULT 0 CHECK (audio_delay_ms BETWEEN -2000 AND 2000);
ALTER TABLE light_timing ADD COLUMN turn_on_lag_json TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0,0]';

UPDATE light_timing
SET audio_delay_ms = MAX(0, lights_offset_ms) - music_offset_ms,
    turn_on_lag_json = (
      SELECT json_group_array(MIN(2000, MAX(0, -MIN(0, light_timing.lights_offset_ms) - entry.value)))
      FROM json_each(light_timing.channel_offsets_json) AS entry
    );

-- Dwell is per song. Existing shows stay unchanged until one is set.
ALTER TABLE shows ADD COLUMN dwell_ms INTEGER NOT NULL DEFAULT 0 CHECK (dwell_ms BETWEEN 0 AND 2000);
