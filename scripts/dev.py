"""Run Intrastack dev with SQL compatible with its semicolon splitter."""
import json
import os
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
os.chdir(root)
config = json.loads(Path("intrastack.config.json").read_text())
preview = Path(".preview-migrations")
preview.mkdir(exist_ok=True)
for migration in Path(config["migrations"]).glob("*.sql"):
    sql = migration.read_text()
    if migration.name == "0006_repair_shows_search.sql":
        # The Worker does not query shows_fts. Keep the rebuild, skip the
        # trigger bodies that dev splits into incomplete statements.
        sql = sql.split("CREATE TRIGGER", 1)[0]
    if migration.name == "0010_purge_orphan_queue.sql":
        sql = sql.replace("JOIN; continue", "JOIN, continue")
    (preview / migration.name).write_text(sql)
config["migrations"] = str(preview)
path = ".preview-config.json"
Path(path).write_text(json.dumps(config))
os.execvp("intrastack", ["intrastack", "dev", "--config", path, *sys.argv[1:]])
