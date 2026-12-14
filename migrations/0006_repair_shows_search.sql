-- Rebuild the derived index from saved shows, preserving all show and audio data.
INSERT INTO shows_fts(shows_fts) VALUES ('rebuild');

CREATE TRIGGER IF NOT EXISTS shows_fts_ai AFTER INSERT ON shows BEGIN
  INSERT INTO shows_fts(rowid, normalized_search_text)
  VALUES (new.rowid, new.normalized_search_text);
END;

CREATE TRIGGER IF NOT EXISTS shows_fts_ad AFTER DELETE ON shows BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, normalized_search_text)
  VALUES ('delete', old.rowid, old.normalized_search_text);
END;

CREATE TRIGGER IF NOT EXISTS shows_fts_au AFTER UPDATE OF normalized_search_text ON shows
WHEN old.normalized_search_text IS NOT new.normalized_search_text BEGIN
  INSERT INTO shows_fts(shows_fts, rowid, normalized_search_text)
  VALUES ('delete', old.rowid, old.normalized_search_text);
  INSERT INTO shows_fts(rowid, normalized_search_text)
  VALUES (new.rowid, new.normalized_search_text);
END;
