"""Local review inbox. Requests contain configuration only and never start an ingestion."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3


def database():
    path = Path(os.environ.get("CATALOG_INTAKE_DB", Path.home() / ".fabric-data-catalog" / "intake.sqlite"))
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("""CREATE TABLE IF NOT EXISTS requests
        (reference TEXT PRIMARY KEY, dataset TEXT NOT NULL, manifest TEXT NOT NULL,
         submitted TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    return db


def submit(manifest):
    config = manifest["dataset_config"]
    required = ("dataset_id", "name", "description", "owner", "steward", "classification", "retention",
                "source_type", "source_provider", "endpoint_location", "schedule", "file_format",
                "landing_path_pattern", "load_mode", "active_schema_version")
    if manifest.get("manifest_version") != 1 or any(not isinstance(config.get(k), str)
            or not config[k].strip() for k in required):
        raise ValueError("Complete the dataset details and source configuration.")
    if not config.get("record_key") or not config.get("layer_locations", {}).get("bronze"):
        raise ValueError("Provide a record key and a planned Bronze destination.")
    if not manifest.get("dataset_columns") or manifest["schema_contract"]["version"] != config["active_schema_version"]:
        raise ValueError("Provide the source schema and matching schema version.")
    content = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    reference = hashlib.sha256(content.encode()).hexdigest()[:24]
    with database() as db:
        db.execute("INSERT OR IGNORE INTO requests(reference,dataset,manifest) VALUES(?,?,?)",
                   (reference, config["dataset_id"], content))
    return {"status": "Pending review", "reference": reference}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="List local submissions or export a manifest for Git review.")
    parser.add_argument("--export", metavar="REFERENCE")
    args = parser.parse_args()
    with database() as db:
        if args.export:
            row = db.execute("SELECT manifest FROM requests WHERE reference=?", (args.export,)).fetchone()
            if not row:
                parser.error("Unknown request reference")
            print(json.dumps(json.loads(row[0]), indent=2))
        else:
            for row in db.execute("SELECT submitted,dataset,reference FROM requests ORDER BY submitted DESC"):
                print(*row, sep="\t")
