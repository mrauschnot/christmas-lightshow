-- Preserve existing automatic shuffle until an admin disables it.
ALTER TABLE playback_control ADD COLUMN auto_shuffle_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_shuffle_enabled IN (0, 1));
