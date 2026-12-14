ALTER TABLE shows ADD COLUMN normalized_title TEXT NOT NULL DEFAULT '';
ALTER TABLE shows ADD COLUMN normalized_search_text TEXT NOT NULL DEFAULT '';

UPDATE shows
SET
  normalized_title = lower(trim(title)),
  normalized_search_text = lower(trim(title))
WHERE normalized_title = '' OR normalized_search_text = '';

CREATE INDEX IF NOT EXISTS idx_shows_normalized_title ON shows(normalized_title);

CREATE VIRTUAL TABLE IF NOT EXISTS shows_fts USING fts5(
  normalized_search_text,
  content='shows',
  content_rowid='rowid',
  tokenize='trigram'
);

INSERT INTO shows_fts(rowid, normalized_search_text)
SELECT rowid, normalized_search_text FROM shows;
