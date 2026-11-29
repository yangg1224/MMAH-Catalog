"""Normalize supported external lineage inputs without storing their source text."""
import csv
import io
import json
from datetime import datetime

from lineage import relationship, save_imported, timestamp


def import_records(kind, content, asset_scope, assets):
    containers = {a["id"]: a for a in assets if a["type"] in {"Lakehouse", "Warehouse"}}
    if asset_scope not in containers:
        raise ValueError("Choose a cataloged lakehouse or warehouse as the default database.")
    workspace = containers[asset_scope]["workspaceId"]
    table_index = {}
    for asset in assets:
        if asset["workspaceId"] == workspace and asset["type"] in {"Table", "View"}:
            key = (asset["parentId"], asset["schema"].casefold(), asset["name"].casefold())
            table_index[key] = asset["id"]
    database_index = {}
    for item in containers.values():
        if item["workspaceId"] == workspace:
            database_index.setdefault(item["name"].casefold(), []).append(item["id"])

    def resolve(database, schema, name):
        if not isinstance(name, str):
            return None
        parents = database_index.get(database.casefold(), []) if database else [asset_scope]
        if len(parents) != 1:
            return None
        return table_index.get((parents[0], (schema or "dbo").casefold(), name.casefold()))

    if kind == "dbt":
        label = "dbt manifest"
        records = dbt_dependencies(json.loads(content), resolve)
    elif kind == "query-log":
        label = "SQL query log"
        records = query_dependencies(content, resolve)
    else:
        raise ValueError("Choose a supported lineage format.")
    rows = {}
    unresolved = 0
    for source, target, observed, mappings in records:
        if not source or not target:
            unresolved += 1
        elif source != target:
            key = json.dumps([source, target, kind, observed])
            edge = rows.setdefault(key, relationship(source,target,"data",label,observedAt=observed,columns=[]))
            edge["columns"] = list({(pair["from"],pair["to"]): pair for pair in edge["columns"]+mappings}.values())
    save_imported(rows)
    return {"resolved": len(rows), "unresolved": unresolved}


def dbt_dependencies(manifest, resolve):
    nodes = manifest["nodes"]
    catalog = {**manifest.get("sources", {}), **nodes}
    metadata = manifest.get("metadata", {})
    moment = metadata.get("generated_at") or timestamp()
    moment = datetime.fromisoformat(moment.replace("Z","+00:00"))
    if moment.tzinfo is None:
        raise ValueError("dbt generated_at must include a time zone.")

    def asset(node):
        return resolve(node.get("database"),node.get("schema"),
                       node.get("identifier") or node.get("alias") or node.get("name"))

    for node in nodes.values():
        if node.get("resource_type") not in {"model","seed","snapshot"}:
            continue
        if node.get("config", {}).get("materialized") == "ephemeral":
            continue
        target = asset(node)
        pending = list(node.get("depends_on", {}).get("nodes", []))
        visited = set()
        while pending:
            name = pending.pop()
            if name in visited:
                continue
            visited.add(name)
            ref = catalog.get(name, {})
            if ref.get("config", {}).get("materialized") == "ephemeral":
                pending.extend(ref.get("depends_on", {}).get("nodes", []))
            else:
                yield asset(ref), target, moment.isoformat(), []


def query_dependencies(content, resolve):
    try:
        import sqlglot
        from sqlglot import exp
        from sqlglot.optimizer.scope import traverse_scope
    except ImportError as exc:
        raise ValueError("SQL query-log import needs the optional SQL parser. See the catalog setup instructions.") from exc
    reader = csv.DictReader(io.StringIO(content))
    if not {"query","observed_at"} <= set(reader.fieldnames or []):
        raise ValueError("The CSV must have query and observed_at columns.")
    for index, row in enumerate(reader):
        if index >= 1000:
            raise ValueError("Split the query log into files of up to 1,000 rows.")
        query = row.get("query") or ""
        if not query or len(query) > 20000:
            yield None,None,None,[]
            continue
        try:
            moment = datetime.fromisoformat(row["observed_at"].replace("Z","+00:00"))
            statements = sqlglot.parse(query, read="tsql")
        except (sqlglot.errors.SqlglotError, ValueError, RecursionError):
            yield None,None,None,[]
            continue
        if moment.tzinfo is None:
            raise ValueError("Each observed_at value needs a time zone.")
        def table_id(table):
            if not isinstance(table, exp.Table) or not isinstance(table.this, exp.Identifier):
                return None
            return resolve(table.catalog,table.db,table.name)

        for statement in statements:
            if isinstance(statement,(exp.Insert,exp.Create)):
                target = statement.this
                if isinstance(target,exp.Schema):
                    target = target.this
                select = statement.expression
            elif isinstance(statement,exp.Select) and statement.args.get("into"):
                target = statement.args["into"].this
                select = statement
            else:
                continue
            if not isinstance(select,exp.Query):
                continue
            sink = table_id(target)
            sources = {table_id(selected) for scope in traverse_scope(select)
                       for _,selected in scope.selected_sources.values() if isinstance(selected,exp.Table)}
            for source in sources:
                yield source,sink,moment.isoformat(),[]
