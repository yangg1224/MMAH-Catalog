"""Collect and store evidence for the loopback Fabric catalog."""
import ast
import json
import os
import sqlite3
import subprocess
from concurrent.futures import as_completed
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def relationship(source, target, kind, label, **details):
    return {"from": source, "to": target, "kind": kind, "label": label, **details}


def collect(assets, pool, pipeline_activities, definition_parts, previous,
            view_references=(), unavailable_views=(), dashboard_tiles=None, dataflow_destinations=None):
    by_item = {(a["workspaceId"], a["id"]): a for a in assets}
    tables = {(a["parentId"], a["schema"].casefold(), a["name"].casefold()): a
              for a in assets if a["type"] in {"Table", "View"}}
    lakehouses = [a for a in assets if a["type"] in {"Lakehouse", "Warehouse"}]
    visible = {a["id"] for a in assets}
    edges = []
    observed = timestamp()

    def scan(asset):
        workspace, item = asset["workspaceId"], asset["id"]
        base = f"workspaces/{workspace}"
        if asset["type"] == "DataPipeline":
            return [
                relationship(item, ref["id"], "calls", f'Calls {ref["type"]}', activity=node["name"])
                for node in pipeline_activities(asset)["nodes"] if node["state"] != "Inactive"
                for ref in node["references"] if (ref["workspaceId"], ref["id"]) in by_item
            ]
        if asset["type"] == "Dashboard":
            return [relationship(source, item, "data", "Power BI dashboard tile")
                    for tile in dashboard_tiles(workspace, item)
                    if (source := next((tile.get(field) for field in ("reportId", "datasetId")
                                        if tile.get(field) in visible), None))]
        if asset["type"] == "Dataflow":
            return [relationship(item, target, "data", "Writes to · dataflow definition")
                    for target in dataflow_destinations(workspace, item) if target in visible]
        if asset["type"] == "Notebook":
            parts = definition_parts(f"{base}/notebooks/{item}/getDefinition?format=ipynb")
            notebook = json.loads(next(value for key, value in parts.items() if key.endswith(".ipynb")))
            dependencies = notebook.get("metadata", {}).get("dependencies", {}).get("lakehouse", {})
            parent = dependencies.get("default_lakehouse")
            found = []
            for cell in notebook.get("cells", []):
                if cell.get("cell_type") != "code":
                    continue
                try:
                    tree = ast.parse("".join(cell.get("source", [])))
                except SyntaxError:
                    continue
                for call in ast.walk(tree):
                    if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute) or not call.args:
                        continue
                    value = call.args[0]
                    if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
                        continue
                    schema, _, name = value.value.rpartition(".")
                    table = tables.get((parent, (schema or "dbo").casefold(), name.casefold()))
                    if not table:
                        continue
                    if call.func.attr == "saveAsTable":
                        found.append(relationship(item, table["id"], "data", "Writes table · notebook definition"))
                    elif (call.func.attr == "table" and isinstance(call.func.value, ast.Name)
                          and call.func.value.id == "spark"):
                        found.append(relationship(table["id"], item, "data", "Reads table · notebook definition"))
            return found

        parts = definition_parts(f"{base}/semanticModels/{item}/getDefinition?format=TMSL")
        model = json.loads(parts["model.bim"]).get("model", {})
        expressions = {entry["name"]: "\n".join(entry["expression"]) if isinstance(entry["expression"], list)
                       else entry["expression"] for entry in model.get("expressions", []) if "expression" in entry}
        found = []
        for model_table in model.get("tables", []):
            for partition in model_table.get("partitions", []):
                source = partition.get("source") or {}
                if source.get("type") != "entity":
                    continue
                expression = expressions.get(source.get("expressionSource"), "")
                candidates = [lake for lake in lakehouses if lake["id"] in expression]
                if not candidates:
                    candidates = [lake for lake in lakehouses if lake.get("sqlHost")
                                  and lake["sqlHost"] in expression and f'"{lake["name"]}"' in expression]
                if not candidates:
                    candidates = [lake for lake in lakehouses if lake["workspaceId"] == workspace
                                  and f'"{lake["name"]}"' in expression]
                if len(candidates) != 1:
                    continue
                table = tables.get((candidates[0]["id"], source.get("schemaName", "dbo").casefold(),
                                    source.get("entityName", "").casefold()))
                if not table:
                    continue
                names = {column["name"].casefold(): column["name"] for column in table["columns"]}
                columns = [{"from": names[column["sourceColumn"].casefold()],
                            "to": model_table["name"] + "." + column["name"]}
                           for column in model_table.get("columns", [])
                           if isinstance(column.get("sourceColumn"), str)
                           and column["sourceColumn"].casefold() in names]
                found.append(relationship(table["id"], item, "data", "Direct Lake · model definition", columns=columns))
        return found

    supported = {"DataPipeline", "Notebook", "SemanticModel"}
    if dashboard_tiles:
        supported.add("Dashboard")
    if dataflow_destinations:
        supported.add("Dataflow")
    tasks = {pool.submit(scan, a): a for a in assets if a["type"] in supported}
    failed = set(unavailable_views)
    checked = {asset["id"] for asset in tasks.values()} | {host["id"] for host, _ in view_references}
    for task in as_completed(tasks):
        asset_id = tasks[task]["id"]
        try:
            edges.extend({**edge, "collector": asset_id} for edge in task.result())
        except (OSError, RuntimeError, ValueError, KeyError, TypeError, AttributeError, StopIteration,
                subprocess.SubprocessError):
            failed.add(asset_id)
    for host, references in view_references:
        for schema, name, database, source_schema, source_name in references:
            containers = [a for a in lakehouses if a["workspaceId"] == host["workspaceId"]
                          and a["name"].casefold() == database.casefold()] if database else [host]
            if len(containers) != 1 or not source_schema:
                continue
            source = tables.get((containers[0]["id"], source_schema.casefold(), source_name.casefold()))
            target = tables.get((host["id"], schema.casefold(), name.casefold()))
            if source and target and source["id"] != target["id"]:
                edges.append(relationship(source["id"], target["id"], "data", "SQL view dependency",
                                          collector=host["id"]))
    distinct = {}
    for edge in edges:
        key = (edge["from"], edge["to"], edge["kind"], edge["label"])
        if key in distinct:
            prior = distinct[key]
            prior["columns"] = list({(p["from"], p["to"]): p
                                     for p in prior.get("columns", []) + edge.get("columns", [])}.values())
        else:
            distinct[key] = {**edge, "observedAt": observed}
    for edge in previous:
        if edge.get("collector") in failed and edge["from"] in visible and edge["to"] in visible:
            distinct.setdefault((edge["from"], edge["to"], edge["kind"], edge["label"]), {**edge, "stale": True})
    return list(distinct.values()), {"scannedAt": observed, "scanned": len(checked | failed),
                                     "failed": len(failed)}, checked - failed


@contextmanager
def _connect():
    path = Path(os.environ.get("CATALOG_LINEAGE_DB", Path.home() / ".fabric-catalog" / "lineage.sqlite"))
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    try:
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS lineage_entries (
                key TEXT PRIMARY KEY, body TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS lineage_observations (
                row_id INTEGER PRIMARY KEY, edge_key TEXT NOT NULL, retired_at TEXT, body TEXT NOT NULL)""")
            db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS lineage_observations_current
                ON lineage_observations (edge_key) WHERE retired_at IS NULL""")
            db.execute("CREATE TABLE IF NOT EXISTS lineage_settings (key TEXT PRIMARY KEY, value INTEGER)")
            yield db
    finally:
        db.close()


def entries():
    with _connect() as db:
        return [json.loads(body) for (body,) in db.execute("SELECT body FROM lineage_entries ORDER BY key")]


def observe(edges, checked, scanned_at):
    """Keep continuous observations across scans and retire only evidence a successful scan checked."""
    with _connect() as db:
        current = {key: json.loads(body) for key, body in db.execute(
            "SELECT edge_key, body FROM lineage_observations WHERE retired_at IS NULL")}
        seen = set()
        for edge in edges:
            key = json.dumps([edge["from"], edge["to"], edge["kind"], edge["label"]])
            prior = current.get(key)
            edge["firstObservedAt"] = prior["firstObservedAt"] if prior else edge["observedAt"]
            seen.add(key)
            if edge.get("stale"):
                continue
            if prior:
                db.execute("UPDATE lineage_observations SET body = ? WHERE edge_key = ? AND retired_at IS NULL",
                           (json.dumps(edge), key))
            else:
                db.execute("INSERT INTO lineage_observations (edge_key, body) VALUES (?, ?)", (key,json.dumps(edge)))
        for key in current.keys() - seen:
            if current[key].get("collector") in checked:
                db.execute("UPDATE lineage_observations SET retired_at = ? WHERE edge_key = ? AND retired_at IS NULL",
                           (scanned_at, key))
        cutoff = (datetime.fromisoformat(scanned_at) - timedelta(days=90)).isoformat()
        db.execute("DELETE FROM lineage_observations WHERE retired_at < ?", (cutoff,))
        return [{**json.loads(body), "retiredAt": retired} for retired, body in db.execute(
            "SELECT retired_at, body FROM lineage_observations WHERE retired_at IS NOT NULL")]


def last_observations():
    with _connect() as db:
        return [json.loads(body) for (body,) in db.execute(
            "SELECT body FROM lineage_observations WHERE retired_at IS NULL")]


def schedule_minutes(interval=None):
    with _connect() as db:
        if interval is not None:
            db.execute("INSERT OR REPLACE INTO lineage_settings VALUES ('interval', ?)", (interval,))
            return interval
        row = db.execute("SELECT value FROM lineage_settings WHERE key = 'interval'").fetchone()
        return row[0] if row else 0


def save(payload, assets, model_columns=None):
    by_id = {a["id"]: a for a in assets}
    source, target = payload.get("from"), payload.get("to")
    if source not in by_id or target not in by_id or source == target:
        raise ValueError("Choose two different catalog assets.")
    key = json.dumps([source, target, "manual"], separators=(",", ":"))
    with _connect() as db:
        if payload.get("remove"):
            db.execute("DELETE FROM lineage_entries WHERE key = ?", (key,))
            return
        columns = payload.get("columns") or []
        def fields(asset):
            return {column["name"] for column in by_id[asset].get("columns", [])} | set((model_columns or {}).get(asset, []))

        if not isinstance(columns, list) or len(columns) > 250 or any(
                not isinstance(pair, dict) or pair.get("from") not in fields(source)
                or pair.get("to") not in fields(target) for pair in columns):
            raise ValueError("Choose existing columns on the source and target.")
        description = str(payload.get("description") or "").strip()[:1000]
        edge = relationship(source, target, "data", "Manual lineage", columns=columns,
                            description=description, observedAt=timestamp(), manual=True)
        db.execute("INSERT OR REPLACE INTO lineage_entries VALUES (?, ?)", (key, json.dumps(edge)))


def save_imported(rows):
    with _connect() as db:
        db.executemany("INSERT OR IGNORE INTO lineage_entries VALUES (?, ?)",
                       ((key, json.dumps(edge)) for key, edge in rows.items()))


def ingest(events, assets):
    by_id = {(f'fabric://{a["workspaceId"]}', a["id"]): a for a in assets}
    known_fields = {a["id"]: {column["name"] for column in a.get("columns", [])} for a in assets}
    added = {}
    unresolved = 0
    for event in events:
        if event.get("eventType") != "COMPLETE":
            continue
        moment = datetime.fromisoformat(event["eventTime"].replace("Z", "+00:00"))
        if moment.tzinfo is None:
            raise ValueError("OpenLineage eventTime must include a time zone.")
        for inp in event.get("inputs", []):
            source = by_id.get((inp.get("namespace"), inp.get("name")))
            for out in event.get("outputs", []):
                target = by_id.get((out.get("namespace"), out.get("name")))
                if not source or not target or source["id"] == target["id"]:
                    unresolved += 1
                    continue
                columns = [
                    {"from": field["field"], "to": name}
                    for name, mapping in out.get("facets", {}).get("columnLineage", {}).get("fields", {}).items()
                    for field in mapping.get("inputFields", [])
                    if (field.get("namespace"), field.get("name")) == (inp.get("namespace"), inp.get("name"))
                    and field.get("field") in known_fields[source["id"]] and name in known_fields[target["id"]]
                ]
                run_id = str(event.get("run", {}).get("runId") or "")[:100]
                key = json.dumps([source["id"], target["id"], "openlineage", run_id, moment.isoformat()])
                added[key] = relationship(source["id"], target["id"], "data", "OpenLineage · completed run",
                                          columns=columns, observedAt=moment.isoformat(), runId=run_id)
    save_imported(added)
    return {"resolved": len(added), "unresolved": unresolved}
