-- Drop queue rows whose show was deleted (UI hid them via JOIN; continue-playback did not).
DELETE FROM queue_entries
WHERE show_id NOT IN (SELECT id FROM shows);
