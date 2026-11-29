"""Build a catalog snapshot from reviewed register YAML and a Git approval reference."""
import argparse
import json
import os
from pathlib import Path
import tempfile

FIELDS = ("dataset_id", "name", "description", "owner", "steward", "classification",
          "retention", "source_provider", "schedule", "active_schema_version")


def build(manifests, scope, approval):
    registrations, targets, columns = {}, {}, []
    for manifest in manifests:
        config = manifest["dataset_config"]
        identity = config["dataset_id"]
        if not identity or identity in registrations:
            raise ValueError(f"Missing or duplicate dataset ID: {identity}")
        if manifest.get("manifest_version") != 1:
            raise ValueError("Unsupported register manifest version")
        registration = {field: config.get(field, "") for field in FIELDS}
        registration["approval"] = approval
        registration["ingestion_manifest_json"] = json.dumps(manifest, sort_keys=True)
        registrations[identity] = registration
        location = config["layer_locations"]["gold"]
        lakehouse, schema, table = location.split(".") if location else ("", "", "")
        matches = [entry for entry in scope if entry["lakehouse"].casefold() == lakehouse.casefold()]
        if len(matches) > 1:
            raise ValueError(f"Ambiguous Gold lakehouse: {location}")
        if matches:
            target = {**matches[0], "schema": schema, "table": table, "dataset_id": identity}
            key = (target["workspaceId"], target["lakehouseId"], schema.casefold(), table.casefold())
            if key in targets:
                raise ValueError(f"Duplicate registration for {location}")
            targets[key] = target
        names = set()
        for column in manifest["dataset_columns"]:
            name = column["name"].strip().casefold()
            if not name or name in names or (matches and not column.get("description_en", "").strip()):
                raise ValueError(f"Missing name, duplicate column or missing English description in {identity}")
            if not isinstance(column.get("personal_information"), bool):
                raise ValueError(f"Missing personal information classification: {name}")
            names.add(name)
            columns.append({**column, "dataset_id": identity})
        if not names:
            raise ValueError(f"Empty schema for {identity}")
    return {"dataset_registration": list(registrations.values()), "dataset_target": list(targets.values()),
            "dataset_column": columns}


if __name__ == "__main__":
    import subprocess
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifests", nargs="+", type=Path)
    parser.add_argument("--scope", type=Path, default=Path(__file__).with_name("gold-scope.json"))
    parser.add_argument("--approval", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    parser_root = Path(__file__).resolve().parents[2] / "dataset-register-fabric"
    script = "process.stdout.write(JSON.stringify(require('yaml').parse(require('fs').readFileSync(0,'utf8'))))"
    manifests = [json.loads(subprocess.run(["node", "-e", script], cwd=parser_root,
                           input=p.read_text(), text=True, capture_output=True, check=True).stdout)
                 for p in args.manifests]
    data = build(manifests,
                 json.loads(args.scope.read_text()), args.approval)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=args.output.parent, delete=False) as staging:
        json.dump(data, staging)
    os.replace(staging.name, args.output)
