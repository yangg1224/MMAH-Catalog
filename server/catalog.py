"""Local, read-only Fabric catalog preview."""
import registration
import intake
import lineage
import lineage_imports
import base64
import json
import sqlite3
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from uuid import UUID
from urllib.parse import parse_qs, urlencode, urlsplit

PROJECT = Path(__file__).resolve().parents[1]
lock = threading.Lock()
state = {"assets": [], "issues": [], "loading": False, "loaded": False, "scanned": 0, "total": 0,
         "lineageEdges": [], "lineageStatus": {}, "lineageHistory": [], "lineageLoading": False}
schedule = {"minutes": 0, "nextRunAt": None}
schedule_changed = threading.Condition()
TYPES = {"Lakehouse", "Warehouse", "SemanticModel", "Report", "Dashboard", "Notebook", "DataPipeline", "Dataflow"}


def fabric_response(path, method="get"):
    result = subprocess.run(
        ["fab", "api", path, "-X", method, "--show_headers", "--json"], capture_output=True, text=True, timeout=25
    )
    try:
        response = json.loads(result.stdout)["result"]["data"][0]
    except (ValueError, KeyError, IndexError) as exc:
        raise RuntimeError("Fabric CLI did not return a response. Check fab auth status.") from exc
    return response


def fabric(path):
    response = fabric_response(path)
    if response["status_code"] != 200:
        raise RuntimeError(f"Fabric API returned HTTP {response['status_code']}.")
    return response["text"]


def definition_parts(path):
    response = fabric_response(path, "post")
    if response["status_code"] == 202:
        operation_id = UUID(response["headers"]["x-ms-operation-id"])
        deadline = time.monotonic() + 55
        while True:
            delay = max(1, int(response.get("headers", {}).get("Retry-After", 2)))
            if time.monotonic() + delay > deadline:
                raise RuntimeError("Fabric is still preparing the item definition. Try again.")
            time.sleep(delay)
            response = fabric_response(f"operations/{operation_id}")
            status = (response.get("text") or {}).get("status")
            if status == "Succeeded":
                response = fabric_response(f"operations/{operation_id}/result")
                break
            if response["status_code"] != 200 or status in {"Failed", "Canceled"}:
                raise RuntimeError("Fabric could not prepare the item definition.")
    if response["status_code"] != 200:
        raise RuntimeError(f"Fabric returned HTTP {response['status_code']} for the item definition.")

    return {part["path"]: base64.b64decode(part["payload"])
            for part in response["text"]["definition"]["parts"]
            if part.get("payloadType", "InlineBase64") == "InlineBase64"}


def pipeline_activities(asset):
    workspace_id, item_id = asset["workspaceId"], asset["id"]
    parts = definition_parts(f"workspaces/{workspace_id}/dataPipelines/{item_id}/getDefinition")
    pipeline = json.loads(parts["pipeline-content.json"])
    nodes, edges = [], []

    def declarations(entries):
        return [
            {"name": name, "type": value.get("type"), "hasDefault": "defaultValue" in value}
            for name, value in entries.items() if isinstance(value, dict)
        ]

    def activity_details(activity):
        policy = activity.get("policy") or {}
        options = activity.get("typeProperties") or {}
        settings = {}
        for field in ("timeout", "retry", "retryIntervalInSeconds", "secureInput", "secureOutput"):
            if field in policy:
                value = policy[field]
                settings[field] = "Expression" if isinstance(value, dict) else value
        references = []
        for field, item_type in (("notebookId", "Notebook"), ("dataflowId", "Dataflow"),
                                 ("pipelineId", "DataPipeline"), ("sparkJobDefinitionId", "SparkJobDefinition")):
            try:
                target_id = str(UUID(str(options.get(field))))
                target_workspace = str(UUID(str(options.get("workspaceId", workspace_id))))
            except ValueError:
                continue
            references.append({"id": target_id, "workspaceId": target_workspace, "type": item_type})
        parameters = options.get("parameters")
        return {
            "description": activity.get("description"),
            "inactiveResult": activity.get("onInactiveMarkAs"),
            "policy": settings,
            "references": references,
            "parameterNames": list(parameters) if isinstance(parameters, dict) else [],
        }

    def collect(activities, branch="", parent=None):
        scope = {}
        for activity in activities:
            index = len(nodes)
            scope[activity["name"]] = index
            nodes.append({"name": activity["name"], "type": activity["type"],
                          "state": activity.get("state", "Active"), "scope": branch,
                          **activity_details(activity)})
        for activity in activities:
            index = scope[activity["name"]]
            predecessors = [dep for dep in activity.get("dependsOn", []) if dep["activity"] in scope]
            for dep in predecessors:
                edges.append({"from": scope[dep["activity"]], "to": index,
                              "label": ", ".join(dep.get("dependencyConditions", [])) or "Depends on"})
            if parent is not None and not predecessors:
                edges.append({"from": parent, "to": index, "label": "Branch entry"})
            options = activity.get("typeProperties", {})
            container = branch + " / " + activity["name"] if branch else activity["name"]
            for key, label in (("activities", "Body"), ("ifTrueActivities", "True"),
                               ("ifFalseActivities", "False"), ("defaultActivities", "Default")):
                if options.get(key):
                    collect(options[key], f"{container} / {label}", index)
            for case in options.get("cases", []):
                collect(case.get("activities", []), f"{container} / Case {case.get('value', '')}", index)

    properties = pipeline.get("properties", {})
    collect(properties.get("activities", []))
    return {"nodes": nodes, "edges": edges, "description": properties.get("description"),
            "parameters": declarations(properties.get("parameters") or {}),
            "variables": declarations(properties.get("variables") or {})}


def list_all(path):
    rows = []
    while path:
        result = fabric(path)
        rows.extend(result["value"])
        next_page = result.get("continuationUri")
        if next_page:
            uri = urlsplit(next_page)
            if uri.netloc != "api.fabric.microsoft.com" or not uri.path.startswith("/v1/"):
                raise RuntimeError("Unexpected Fabric continuation URL.")
            path = uri.path[4:] + ("?" + uri.query if uri.query else "")
        elif result.get("continuationToken"):
            path = path.split("?")[0] + "?" + urlencode({"continuationToken": result["continuationToken"]})
        else:
            path = None
    return rows


def inventory(workspace):
    wid = workspace["id"]
    return [
        {"id": item["id"], "name": item["displayName"], "type": item["type"],
         "description": item.get("description") or "", "workspace": workspace["displayName"],
         "workspaceId": wid}
        for item in list_all(f"workspaces/{wid}/items") if item["type"] in TYPES
    ]


def power_bi(path):
    url = f"https://api.powerbi.com/v1.0/myorg/{path}"
    result = subprocess.run(
        ["az", "rest", "--method", "get", "--resource", "https://analysis.windows.net/powerbi/api",
         "--url", url, "--output", "json"], capture_output=True, text=True, timeout=30, check=True
    )
    return json.loads(result.stdout)


def report_models(workspace_id):
    return {report["id"]: report["datasetId"]
            for report in power_bi(f"groups/{workspace_id}/reports")["value"] if report.get("datasetId")}


def dashboard_tiles(workspace_id, item_id):
    return power_bi(f"groups/{workspace_id}/dashboards/{item_id}/tiles")["value"]


def dataflow_dependencies(workspace_id, item_id):
    return fabric(f"workspaces/{workspace_id}/items/{item_id}/relations/downstream?beta=true")


ASSET_INFO_SECTIONS = {
    "Dataflow": {"configuration", "connections", "destinations", "runs"},
    "DataPipeline": {"runs"},
    "Notebook": {"configuration", "runs"},
    "Lakehouse": {"storage"},
    "Warehouse": {"storage"},
    "Report": {"pages"},
    "SemanticModel": {"configuration", "refreshes"},
}


def asset_info(asset, section):
    workspace, item = asset["workspaceId"], asset["id"]
    base = f"workspaces/{workspace}"
    power_bi_group = f"groups/{workspace}"
    kind = asset["type"]

    if section == "runs":
        fields = ("id", "jobType", "invokeType", "status", "startTimeUtc", "endTimeUtc")
        runs = list_all(f"{base}/items/{item}/jobs/instances")
        runs.sort(key=lambda run: run.get("startTimeUtc") or "", reverse=True)
        return {"runs": [{field: run.get(field) for field in fields} for run in runs[:25]]}
    if section == "connections":
        return {"connections": [
            {"name": row.get("displayName"), "type": row.get("connectivityType"),
             "connector": (row.get("connectionDetails") or {}).get("type")}
            for row in list_all(f"{base}/items/{item}/connections")
        ]}
    if section == "destinations":
        result = dataflow_dependencies(workspace, item)
        ids = {edge["itemId"] for edge in result.get("relations", [])
               if edge.get("relationType") == "PushData" and edge.get("dependentOnItemId") == item}
        return {"destinations": [{"name": row.get("displayName"), "type": row.get("type")}
                                 for row in result.get("items", []) if row["id"] in ids]}
    if section == "storage":
        collection = "lakehouses" if kind == "Lakehouse" else "warehouses"
        properties = fabric(f"{base}/{collection}/{item}").get("properties") or {}
        fields = ("oneLakeTablesPath", "oneLakeFilesPath", "defaultSchema", "createdDate", "collationType")
        result = {field: properties[field] for field in fields if properties.get(field) is not None}
        sql = properties.get("sqlEndpointProperties") or {}
        if sql.get("provisioningStatus"):
            result["sqlStatus"] = sql["provisioningStatus"]
        return {"storage": result}
    if section == "pages":
        pages = power_bi(f"{power_bi_group}/reports/{item}/pages")["value"]
        return {"pages": [{"name": row.get("displayName"), "order": row.get("order")} for row in pages]}
    if section == "refreshes":
        rows = power_bi(f"{power_bi_group}/datasets/{item}/refreshes?$top=15")["value"]
        fields = ("requestId", "refreshType", "status", "startTime", "endTime")
        return {"runs": [{field: row.get(field) for field in fields} for row in rows]}

    if kind == "Dataflow":
        parts = definition_parts(f"{base}/dataflows/{item}/getDefinition")
        definition = json.loads(parts["queryMetadata.json"])
        return {"locale": definition.get("documentLocale"), "formatVersion": definition.get("formatVersion"),
                "queries": [{"name": query.get("queryName") or name,
                             "loadEnabled": query.get("loadEnabled"), "hidden": query.get("isHidden"),
                             "group": query.get("queryGroupId")}
                            for name, query in (definition.get("queriesMetadata") or {}).items()]}
    if kind == "Notebook":
        parts = definition_parts(f"{base}/notebooks/{item}/getDefinition?format=ipynb")
        notebook_path = next(path for path in parts if path.endswith(".ipynb"))
        definition = json.loads(parts[notebook_path])
        metadata = definition.get("metadata") or {}
        dependencies = metadata.get("dependencies") or {}
        lakehouses = dependencies.get("lakehouse") or {}
        environment = dependencies.get("environment") or {}
        return {"language": (metadata.get("language_info") or {}).get("name")
                or (metadata.get("kernelspec") or {}).get("language"),
                "codeCells": sum(cell.get("cell_type") == "code" for cell in definition.get("cells", [])),
                "markdownCells": sum(cell.get("cell_type") == "markdown" for cell in definition.get("cells", [])),
                "defaultLakehouseId": lakehouses.get("default_lakehouse"),
                "defaultLakehouse": lakehouses.get("default_lakehouse_name"),
                "attached": [row["id"] for row in lakehouses.get("known_lakehouses", []) if row.get("id")],
                "environmentId": environment.get("environmentId")}

    parts = definition_parts(f"{base}/semanticModels/{item}/getDefinition?format=TMSL")
    definition = json.loads(parts["model.bim"])
    model = definition.get("model") or {}
    tables = model.get("tables") or []
    return {"compatibilityLevel": definition.get("compatibilityLevel"), "culture": model.get("culture"),
            "defaultMode": model.get("defaultMode"), "relationshipCount": len(model.get("relationships") or []),
            "tables": [{"name": row["name"], "columns": len(row.get("columns") or []),
                        "measures": [m["name"] for m in row.get("measures") or []],
                        "modes": sorted({p["mode"] for p in row.get("partitions") or [] if p.get("mode")}),
                        "hidden": bool(row.get("isHidden"))} for row in tables]}


def endpoint(item):
    wid, iid = item["workspaceId"], item["id"]
    kind = "lakehouses" if item["type"] == "Lakehouse" else "warehouses"
    properties = fabric(f"workspaces/{wid}/{kind}/{iid}").get("properties", {})
    return properties.get("sqlEndpointProperties", {}).get("connectionString") or properties.get("connectionString")


def sql_token():
    return subprocess.run(
        ["az", "account", "get-access-token", "--resource", "https://database.windows.net/",
         "--query", "accessToken", "-o", "tsv"],
        capture_output=True, text=True, timeout=25, check=True,
    ).stdout.strip()


def read_asset(asset_id, operation):
    with lock:
        asset = next((item for item in state["assets"] if item["id"] == asset_id), None)
        parent = next((item for item in state["assets"] if asset and
                       item["id"] == asset.get("parentId") and item["workspaceId"] == asset["workspaceId"]), None)
    if not asset or not parent or not asset.get("columns"):
        return {"error": "No readable SQL table or view for this asset."}
    host = endpoint(parent)
    if not host:
        return {"error": "No SQL endpoint was returned for the source."}
    payload = {"token": sql_token(), "items": [{**parent, "host": host}],
               "operation": operation, "asset": asset}
    result = subprocess.run(
        ["node", str(PROJECT / "server" / "tables.cjs")],
        input=json.dumps(payload), capture_output=True, text=True, timeout=32, check=True,
    )
    response = json.loads(result.stdout)
    return {"error": response["issue"]} if "issue" in response else response


def refresh():
    assets, issues = [], []
    with lock:
        previous = state["lineageEdges"]
    try:
        persisted = lineage.last_observations()
        latest = {(edge["from"], edge["to"], edge["kind"], edge["label"]): edge for edge in persisted}
        latest.update({(edge["from"], edge["to"], edge["kind"], edge["label"]): edge for edge in previous})
        previous = list(latest.values())
    except (OSError, sqlite3.Error):
        pass
    lineage_edges, lineage_status = previous, None
    lineage_history = None
    view_references, unavailable_views = [], []
    try:
        with ThreadPoolExecutor(max_workers=6) as pool:
            workspaces = list_all("workspaces")
            inventories = {pool.submit(inventory, w): w for w in workspaces}
            for task in as_completed(inventories):
                try:
                    assets.extend(task.result())
                except Exception as exc:
                    issues.append(f'{inventories[task]["displayName"]}: {exc}')
            report_groups = {item["workspaceId"] for item in assets if item["type"] == "Report"}
            requests = {pool.submit(report_models, wid): wid for wid in report_groups}
            for task in as_completed(requests):
                try:
                    models = task.result()
                    for asset in assets:
                        if asset["type"] == "Report" and asset["id"] in models:
                            asset["modelId"] = models[asset["id"]]
                            asset["modelObservedAt"] = lineage.timestamp()
                except (OSError, subprocess.SubprocessError, ValueError, KeyError):
                    issues.append(f"Report lineage unavailable for workspace {requests[task]}.")
            try:
                registration.refresh_remote(sql_token)
            except (OSError, KeyError, ValueError, subprocess.SubprocessError):
                issues.append("Registration refresh unavailable. Showing last available registration metadata.")
            targets = [item for item in assets if item["type"] in {"Lakehouse", "Warehouse"}]
            with lock:
                state.update(assets=list(assets), issues=list(issues), total=len(targets), scanned=0)
            endpoints = {pool.submit(endpoint, item): item for item in targets}
            connections = []
            for task in as_completed(endpoints):
                item = endpoints[task]
                try:
                    host = task.result()
                    if not host:
                        raise RuntimeError("No SQL endpoint returned.")
                    connections.append({**item, "host": host})
                    item["sqlHost"] = host
                except Exception as exc:
                    issues.append(f'{item["workspace"]} / {item["name"]}: {exc}')
            if connections:
                token = sql_token()
                with subprocess.Popen(["node", str(PROJECT / "server" / "tables.cjs")],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.DEVNULL, text=True) as process:
                    process.stdin.write(json.dumps({"token": token, "items": connections}))
                    process.stdin.close()
                    sql_items = {item["id"]: item for item in targets}
                    for line in process.stdout:
                        data = json.loads(line)
                        if "issue" in data:
                            issues.append(data["issue"])
                        else:
                            assets.extend(data["assets"])
                        sql_item = sql_items.get(data.get("itemId"))
                        if sql_item and (data.get("viewLineageUnavailable") or "issue" in data):
                            unavailable_views.append(sql_item["id"])
                        elif sql_item:
                            view_references.append((sql_item, data["viewReferences"]))
                        with lock:
                            state["scanned"] += 1
                            state.update(assets=list(assets), issues=list(issues))
                    if process.wait() != 0:
                        issues.append("The SQL metadata worker stopped early.")
            with lock:
                state.update(loading=False, loaded=True, lineageLoading=True, assets=list(assets), issues=list(issues),
                             lineageEdges=[{**edge, "stale": True} for edge in previous])
            lineage_edges, lineage_status, checked = lineage.collect(
                assets, pool, pipeline_activities, definition_parts, previous, view_references, unavailable_views,
                dashboard_tiles=dashboard_tiles,
                dataflow_destinations=lambda workspace, item: {
                    edge["itemId"] for edge in dataflow_dependencies(workspace, item).get("relations", [])
                    if edge.get("relationType") == "PushData" and edge.get("dependentOnItemId") == item
                })
            try:
                lineage_history = lineage.observe(lineage_edges, checked, lineage_status["scannedAt"])
            except (OSError, sqlite3.Error):
                issues.append("Lineage history storage is unavailable.")
            if lineage_status["failed"]:
                issues.append(f'Lineage evidence was unavailable for {lineage_status["failed"]} sources.')
    except subprocess.CalledProcessError:
        issues.append("SQL catalog could not sign in. Check the Azure CLI session.")
    except Exception as exc:
        issues.append(str(exc))
    finally:
        with lock:
            state.update(assets=assets or state["assets"], issues=issues, loading=False, loaded=True, lineageLoading=False,
                         lineageEdges=lineage_edges, lineageStatus=lineage_status or state["lineageStatus"])
            if lineage_history is not None:
                state["lineageHistory"] = lineage_history


def start():
    with lock:
        if state["loading"] or state["lineageLoading"]:
            return
        state.update(loading=True, scanned=0, total=0)
    threading.Thread(target=refresh, daemon=True).start()


def set_schedule(minutes, persist=False):
    if type(minutes) is not int or (minutes and not 5 <= minutes <= 10080):
        raise ValueError("Enter zero or an interval from 5 to 10,080 minutes.")
    with schedule_changed:
        if persist:
            lineage.schedule_minutes(minutes)
        schedule.update(minutes=minutes, nextRunAt=(datetime.now(timezone.utc) + timedelta(minutes=minutes))
                        .isoformat() if minutes else None)
        schedule_changed.notify_all()


def scheduled_refresh():
    while True:
        with schedule_changed:
            schedule_changed.wait_for(lambda: schedule["nextRunAt"] is not None)
            deadline = datetime.fromisoformat(schedule["nextRunAt"])
            delay = (deadline - datetime.now(timezone.utc)).total_seconds()
            if delay > 0:
                schedule_changed.wait(delay)
                continue
            schedule["nextRunAt"] = (datetime.now(timezone.utc) + timedelta(minutes=schedule["minutes"])).isoformat()
        start()


class Handler(SimpleHTTPRequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        host = f"127.0.0.1:{self.server.server_port}"
        if self.headers.get("Host") != host:
            self.send_error(403)
            return False
        if self.command == "POST" and self.headers.get("Origin", f"http://{host}") != f"http://{host}":
            self.send_error(403)
            return False
        return True

    def do_GET(self):
        url = urlsplit(self.path)
        wizard_files = {"/register/": "index.html", "/register/register.js": "register.js",
                        "/register/style.css": "style.css"}
        if url.path in wizard_files:
            filename = wizard_files[url.path]
            wizard = PROJECT.parent / "dataset-register"
            if not wizard.is_dir():
                wizard = PROJECT.parent / "metadata-design" / "dataset-register"
            try:
                content = (wizard / filename).read_bytes()
            except FileNotFoundError:
                self.send_error(404, "Registration wizard files are unavailable")
                return
            self.send_response(200)
            self.send_header("Content-Type", self.guess_type(filename))
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if url.path == "/api/catalog/asset/info":
            query = parse_qs(url.query)
            asset_id = query.get("id", [""])[0]
            section = query.get("section", [""])[0]
            with lock:
                asset = next((item for item in state["assets"] if item["id"] == asset_id), None)
            if asset is None or section not in ASSET_INFO_SECTIONS.get(asset["type"], set()):
                self.send_error(404, "Asset information not available")
                return
            try:
                self.send_json(asset_info(asset, section))
            except RuntimeError as exc:
                self.send_json({"error": str(exc)})
            except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError):
                self.send_json({"error": "Fabric did not return this metadata for the current account."})
            return
        if url.path == "/api/catalog/pipeline/activities":
            asset_id = parse_qs(url.query).get("id", [""])[0]
            with lock:
                asset = next((item for item in state["assets"]
                              if item["id"] == asset_id and item["type"] == "DataPipeline"), None)
            if asset is None:
                self.send_error(404, "Pipeline not found")
                return
            try:
                self.send_json(pipeline_activities(asset))
            except RuntimeError as exc:
                self.send_json({"error": str(exc)})
            except (OSError, ValueError, KeyError, StopIteration, subprocess.SubprocessError):
                self.send_json({"error": "The pipeline definition could not be read. Try again."})
            return
        if url.path == "/api/catalog/asset":
            asset_id = parse_qs(url.query).get("id", [""])[0]
            with lock:
                asset = next((item for item in state["assets"] if item["id"] == asset_id), None)
            if asset is None:
                self.send_error(404, "Asset not found")
                return
            self.send_json(next(registration.attach([{key: value for key, value in asset.items()
                                                      if key != "sqlHost"}])))
            return
        if url.path == "/api/catalog":
            with lock:
                snapshot = {
                    **state,
                    "assets": [
                        {**{key: value for key, value in item.items() if key not in {"columns", "sqlHost"}},
                         **({"columnCount": len(item["columns"])} if "columns" in item else {})}
                        for item in registration.attach(state["assets"])
                    ],
                }
                ids = {item["id"] for item in snapshot["assets"]}
                for name in ("lineageEdges", "lineageHistory"):
                    snapshot[name] = [edge for edge in snapshot[name] if edge["from"] in ids and edge["to"] in ids]
            self.send_json(snapshot)
            return
        if url.path == "/api/catalog/lineage/workflow":
            with schedule_changed:
                workflow = dict(schedule)
            self.send_json(workflow)
            return
        if url.path == "/api/catalog/lineage/entries":
            with lock:
                ids = {asset["id"] for asset in state["assets"]}
            try:
                self.send_json({"entries": [edge for edge in lineage.entries()
                                            if edge["from"] in ids and edge["to"] in ids]})
            except (OSError, sqlite3.Error):
                self.send_error(503, "Lineage storage unavailable")
            return
        super().do_GET()

    def send_json(self, payload):
        data = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        url = urlsplit(self.path)
        if url.path == "/api/catalog/lineage/workflow":
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= 1000:
                    raise ValueError("Invalid schedule.")
                minutes = json.loads(self.rfile.read(length))["minutes"]
                set_schedule(minutes, persist=True)
                self.send_json({"saved": True})
            except (KeyError, ValueError, TypeError) as exc:
                self.send_json({"error": str(exc)})
            except (OSError, sqlite3.Error):
                self.send_json({"error": "The schedule could not be saved."})
            return
        if url.path in {"/api/catalog/lineage/entries", "/api/catalog/lineage/openlineage",
                        "/api/catalog/lineage/import"}:
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= 2_000_000:
                    raise ValueError("Lineage payload size is invalid.")
                payload = json.loads(self.rfile.read(length))
                with lock:
                    assets = state["assets"]
                    edges = state["lineageEdges"]
                if url.path.endswith("/openlineage"):
                    result = lineage.ingest(payload if isinstance(payload, list) else [payload], assets)
                elif url.path.endswith("/import"):
                    result = lineage_imports.import_records(payload["kind"], payload["content"], payload["scope"], assets)
                else:
                    model_columns = {}
                    for edge in edges:
                        if edge["label"] == "Direct Lake · model definition":
                            model_columns.setdefault(edge["to"], set()).update(pair["to"] for pair in edge["columns"])
                    lineage.save(payload, assets, model_columns)
                    result = {"saved": True}
                self.send_json(result)
            except (ValueError, TypeError, KeyError, AttributeError) as exc:
                self.send_json({"error": str(exc) if type(exc) is ValueError else "Check the lineage entry format."})
            except (OSError, sqlite3.Error):
                self.send_json({"error": "Lineage storage is unavailable."})
            return
        if url.path == "/api/registration/requests":
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= 2_000_000:
                    raise ValueError("Registration payload size is invalid.")
                self.send_json(intake.submit(json.loads(self.rfile.read(length))))
            except (KeyError, ValueError, TypeError, AttributeError):
                self.send_json({"error": "Check the required dataset, source, destination and schema fields."})
            return
        modes = {"sample", "queries", "profile"}
        if url.path.startswith("/api/catalog/asset/") and url.path.rsplit("/", 1)[-1] in modes:
            operation = url.path.rsplit("/", 1)[-1]
            asset_id = parse_qs(url.query).get("id", [""])[0]
            try:
                self.send_json(read_asset(asset_id, operation))
            except (RuntimeError, subprocess.SubprocessError, ValueError):
                self.send_json({"error": "Fabric did not return this data. Check SQL endpoint access and try again."})
            return
        if self.path != "/api/catalog/refresh":
            self.send_error(404)
            return
        start()
        self.send_response(202)
        self.end_headers()


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=58576)
    parser.add_argument("--lineage-interval", type=int, metavar="MINUTES",
                        help="Repeat the catalog and lineage refresh at this interval.")
    args = parser.parse_args()
    if args.lineage_interval and not 5 <= args.lineage_interval <= 10080:
        parser.error("--lineage-interval must be zero or between 5 and 10,080 minutes")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory=str(PROJECT / "preview")))
    try:
        state["lineageEdges"] = [{**edge, "stale": True} for edge in lineage.last_observations()]
        set_schedule(args.lineage_interval if args.lineage_interval is not None else lineage.schedule_minutes())
    except (OSError, sqlite3.Error):
        pass
    start()
    threading.Thread(target=scheduled_refresh, daemon=True).start()
    print(f"Catalog preview: http://127.0.0.1:{server.server_port}/", flush=True)
    server.serve_forever()
