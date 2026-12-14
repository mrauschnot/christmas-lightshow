import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SearchMigrationTests(unittest.TestCase):
    def test_repair_and_keep_index_in_sync(self):
        db = sqlite3.connect(':memory:')
        for migration in sorted((ROOT / 'migrations').glob('*.sql')):
            if migration.name.startswith('0006'):
                break
            db.executescript(migration.read_text())
        db.execute("""INSERT INTO shows
            (id, owner_user_id, title, duration_ms, audio_key, audio_bytes,
             program_json, peaks_json, normalized_title, normalized_search_text)
            VALUES ('existing', 'owner', 'Jingle Bell Rock', 130000, 'song.mp3',
                    100, '{}', '[]', 'jingle bell rock', 'jingle bell rock')""")
        # The old code deleted terms before indexing a newly inserted row.
        try:
            db.execute("""INSERT INTO shows_fts(shows_fts, rowid, normalized_search_text)
                VALUES ('delete', 1, 'jingle bell rock')""")
        except sqlite3.DatabaseError:
            pass
        db.executescript((ROOT / 'migrations/0006_repair_shows_search.sql').read_text())

        def check_integrity():
            db.execute("INSERT INTO shows_fts(shows_fts, rank) VALUES ('integrity-check', 1)")

        check_integrity()
        self.assertEqual(db.execute("SELECT id, audio_key FROM shows").fetchall(),
                         [('existing', 'song.mp3')])
        db.execute("UPDATE shows SET normalized_search_text='winter wonderland' WHERE id='existing'")
        check_integrity()
        self.assertEqual(db.execute("SELECT rowid FROM shows_fts WHERE shows_fts MATCH 'jingle'").fetchall(), [])
        self.assertEqual(db.execute("SELECT rowid FROM shows_fts WHERE shows_fts MATCH 'winter'").fetchall(), [(1,)])
        db.execute("""INSERT INTO shows SELECT 'new', owner_user_id, title, duration_ms, audio_key,
            audio_bytes, music_offset_ms, lights_offset_ms, program_json, peaks_json,
            created_at, updated_at, channel_offsets_json, normalized_title,
            normalized_search_text FROM shows WHERE id='existing'""")
        check_integrity()
        db.execute("DELETE FROM shows WHERE id='existing'")
        check_integrity()
        self.assertEqual(len(db.execute("SELECT rowid FROM shows_fts WHERE shows_fts MATCH 'winter'").fetchall()), 1)


if __name__ == '__main__':
    unittest.main()
