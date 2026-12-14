-- One queued request is one play. Keep the earliest start and retain the
-- redundant event rows in an archive so this correction is reversible.
CREATE TABLE play_history_duplicate_archive AS
SELECT h.* FROM play_history h
WHERE h.queue_entry_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM play_history earlier
  WHERE earlier.queue_entry_id = h.queue_entry_id
    AND (earlier.played_at < h.played_at
      OR (earlier.played_at = h.played_at AND earlier.id < h.id))
);
DELETE FROM play_history
WHERE id IN (SELECT id FROM play_history_duplicate_archive);
CREATE UNIQUE INDEX idx_play_history_queue_request
  ON play_history (queue_entry_id) WHERE queue_entry_id IS NOT NULL;
