"""Exit successfully only if the staged Gold output satisfies its published contract."""
import argparse
import json
from pathlib import Path
import sys
from urllib.parse import urlencode
from urllib.request import urlopen


def check(asset):
    registration = asset.get("registration") or {}
    if registration.get("stale") or registration.get("status") != "Registered":
        raise ValueError(registration.get("status") or "No Gold registration in scope")
    if not registration["columns"] or any(not col.get("description_en", "").strip()
                                          for col in registration["columns"]):
        raise ValueError("Incomplete English column documentation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--catalog-url")
    source.add_argument("--staged-schema", type=Path, help="JSON asset with workspaceId, parentId, schema, name, type and columns")
    parser.add_argument("--asset-id")
    args = parser.parse_args()
    if args.staged_schema:
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
        from registration import attach
        staged = json.loads(args.staged_schema.read_text())
        check(next(attach([staged])))
    else:
        if not args.asset_id:
            parser.error("--catalog-url requires --asset-id")
        with urlopen(args.catalog_url.rstrip("/") + "/api/catalog/asset?" +
                     urlencode({"id": args.asset_id}), timeout=30) as response:
            check(json.load(response))
