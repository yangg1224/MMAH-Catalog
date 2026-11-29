"""Refresh the Toronto GeoExplore example. Run from any directory with Fabric CLI access."""
import argparse
from datetime import datetime, timezone
import fcntl
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import catalog

OUTPUT = ROOT / "preview/hub/municipal-coverage.json"
PLACES = {"20002": "Toronto"}
WORKSPACE = "d2fa32e6-fbe2-4292-a087-ebacdfb06f47"
SOURCE = ("f5267671-4691-4032-8edd-b6126fd45bc8", "lh_MPDR_silver", "fact_application", ["mun_id"], "MUNID")


class CoverageReadError(RuntimeError):
    """A diagnostic suitable for the GeoExplore panel."""


def read_distinct(source):
    item, database, table, fields, _ = source
    parent = dict(id=item, workspaceId=WORKSPACE, type="Lakehouse", name=database, workspace="MMAH-sandbox")
    payload = dict(items=[dict(parent, host=catalog.endpoint(parent))], token=catalog.sql_token(),
                   operation="distinct-geography",
                   asset=dict(schema="dbo", name=table, columns=[dict(name=f) for f in fields]))
    run = subprocess.run(["node", str(ROOT / "server/tables.cjs")], input=json.dumps(payload),
                         text=True, capture_output=True, timeout=100, check=True)
    result = json.loads(run.stdout)
    if "rows" not in result:
        if result.get("number") == 7451:
            raise CoverageReadError("Fabric SQL could not obtain access to the table’s storage (error 7451).")
        if result.get("code") == "ETIMEOUT":
            raise CoverageReadError("Fabric SQL timed out while checking the geographic columns.")
        raise CoverageReadError("Fabric SQL could not read the geographic columns.")
    return result["rows"]


def refresh_source(source, previous, read, now):
    item, database, table, fields, system = source
    asset_id = json.dumps([WORKSPACE, item, "dbo", table], separators=(",", ":"))
    record = dict(assetId=asset_id, dataset=table, lakehouse=database, system=system, fields=fields,
                  attemptedAt=now, checkedAt=None, matches={}, distinctRows=None)
    try:
        rows = read(source)
        ids = {str(row[0]) for row in rows if row[0] is not None}
        record.update(matches={id: f"{fields[0]} = {id}" for id in PLACES if id in ids},
                      checkedAt=now, distinctRows=len(rows), status="current")
    except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"{database}.{table}: {error}", file=sys.stderr)
        if previous and all(previous.get(key) == record[key] for key in ("assetId", "fields", "system")):
            for key in ("checkedAt", "matches", "distinctRows"):
                record[key] = previous[key]
            record["matches"] = {id: why for id, why in record["matches"].items() if id in PLACES}
        record["failureReason"] = str(error) if isinstance(error, CoverageReadError) else "The coverage check could not finish."
        record["status"] = "stale" if record["checkedAt"] else "unavailable"
    return record


def refresh(path):
    previous = json.loads(path.read_text()) if path.exists() else {}
    old = next((r for r in previous.get("datasets", []) if r["dataset"] == SOURCE[2]), None)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    record = refresh_source(SOURCE, old, read_distinct, now)
    snapshot = dict(places=PLACES, datasets=[record])
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as tmp:
        json.dump(snapshot, tmp, indent=2)
        tmp.write("\n")
    Path(tmp.name).replace(path)
    print(record["dataset"], record["status"], record["matches"])
    return record["status"] == "current"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    path = parser.parse_args().output.resolve()
    # Serialize refreshes across reads as well as the atomic replacement.
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        sys.exit(0 if refresh(path) else 1)
