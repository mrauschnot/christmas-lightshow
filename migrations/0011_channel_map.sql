-- Which physical outlet each show channel drives. Identity leaves wiring unchanged.
ALTER TABLE light_timing ADD COLUMN channel_map_json TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6,7]';
