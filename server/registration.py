import json
import os
import subprocess
from pathlib import Path

DIRECTORY = Path(__file__).resolve().parents[1] / "registration"
TYPE_GROUPS = {"varchar": "string", "nvarchar": "string", "char": "string", "int": "integer",
               "bigint": "long", "float": "double", "bit": "boolean", "datetime2": "timestamp",
               "numeric": "decimal"}


remote_snapshot = None
remote_error = False


def refresh_remote(token_provider):
    global remote_snapshot, remote_error
    host = os.environ.get("CATALOG_REGISTER_SQL_HOST")
    if not host:
        return
    remote_error = True
    database = os.environ["CATALOG_REGISTER_DATABASE"]
    result = subprocess.run(
        ["node", str(Path(__file__).with_name("register-read.cjs"))],
        input=json.dumps({"host": host, "database": database, "token": token_provider()}),
        capture_output=True, text=True, timeout=135, check=True)
    remote_snapshot = json.loads(result.stdout)
    remote_error = False


def attach(assets):
    scope = {(row["workspaceId"], row["lakehouseId"]) for row in json.loads((DIRECTORY / "gold-scope.json").read_text())}
    source = Path(os.environ.get("CATALOG_REGISTER_SNAPSHOT", DIRECTORY / "published.json"))
    records = {}
    remote = bool(os.environ.get("CATALOG_REGISTER_SQL_HOST"))
    data = remote_snapshot if remote else None
    unavailable = remote and (remote_error or data is None)
    if not remote:
        try:
            data = json.loads(source.read_text())
        except FileNotFoundError:
            unavailable = "CATALOG_REGISTER_SNAPSHOT" in os.environ
        except (ValueError, OSError):
            unavailable = True
    if data is not None:
        datasets = {row["dataset_id"]: {k: v for k, v in row.items() if k != "ingestion_manifest_json"}
                    for row in data["dataset_registration"]}
        columns = {}
        for row in data["dataset_column"]:
            columns.setdefault(row["dataset_id"], []).append(row)
        for target in data["dataset_target"]:
            key = (target["workspaceId"], target["lakehouseId"], target["schema"].casefold(), target["table"].casefold())
            dataset = target["dataset_id"]
            records[key] = (datasets[dataset], columns[dataset])
    for asset in assets:
        parent = (asset["workspaceId"], asset.get("parentId"))
        if asset["type"] not in {"Table", "View"} or parent not in scope:
            yield asset
            continue
        key = (*parent, asset["schema"].casefold(), asset["name"].casefold())
        record, documented = records.get(key, ({}, []))
        contract = {c["name"].casefold(): c for c in documented}
        differences, merged = [], []
        for column in asset.get("columns", []):
            name = column["name"]
            expected = contract.pop(name.casefold(), {})
            actual_type = column["dataType"].casefold()
            if record and not expected:
                differences.append(f"Added column: {name}")
            elif expected and TYPE_GROUPS.get(actual_type, actual_type) != expected["type"].casefold():
                differences.append(f"Type changed: {name} ({expected['type']} → {actual_type})")
            merged.append({**expected, "name": name})
        differences.extend(f"Missing column: {c['name']}" for c in contract.values())
        status = ("Schema changed" if differences else "Registered") if record else "Registration required"
        if unavailable and not record:
            status = "Registration unknown"
        yield {**asset, "registration": {"stale": unavailable, "status": status, "record": record, "columns": merged, "changes": differences}}
