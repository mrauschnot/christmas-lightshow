-- Hold brief flashes long enough to be visible across the whole library.
ALTER TABLE light_timing ADD COLUMN minimum_on_ms INTEGER NOT NULL DEFAULT 300 CHECK (minimum_on_ms BETWEEN 0 AND 2000);
