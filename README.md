# MMAH Data Hub

`preview/` contains the English catalog interface. The local server reads live Fabric item metadata and SQL-visible table and view metadata. This preview keeps the search index in memory. The target design below persists the catalog and operational history to OneLake. Source tables stay in their original Fabric workspaces.

## Run locally

Use an authenticated Fabric CLI session for workspace discovery and an Azure CLI session for Fabric SQL metadata. The server also needs Python 3, Node.js, and the `tedious` driver. It can use the driver already installed in the sibling `dataset-register-fabric` project. For a standalone checkout, install it with `npm install --no-save --no-package-lock tedious` in this directory.

```sh
python3 server/catalog.py
```

Home lists the catalog functions. Open **Explore municipal boundaries** or visit `/boundaries/` to load the map. The map assets are in `preview/hub/`.

### Toronto dataset example

Select Toronto’s single-tier municipal boundary in the map or search results, then choose **View municipal datasets**. The example links to `lh_MPDR_silver.dbo.fact_application` when its `mun_id` column contains Toronto’s Ontario MUNID, `20002`.

Run `python3 tools/municipal_coverage.py` to refresh the Toronto example from Fabric. A failed read keeps the last verified result and its date. Run `python3 tests/test_municipal_coverage.py` to check refresh behaviour, or `node tests/municipal-coverage.cjs` with the catalog running and the test dependencies installed to verify the map, search and catalog link.

To rebuild the parent table, fetch the source layers, then run the build. The build writes `preview/hub/parents.json`. Large source GeoJSON files stay out of git.

```sh
python tools/fetch_sources.py
python tools/build_parents.py
```

Open http://127.0.0.1:58576/. Use **Search Fabric assets** to filter by workspace or asset type. Results appear as scans finish, and **Coverage details** lists inaccessible sources. **Refresh** runs a new read-only scan. The catalog reads item properties and SQL metadata. A semantic model result shows its item metadata. Table and view detail pages expose live column metadata and on-demand SQL reads for Sample Data, Queries, and Data Observability. Sample Data displays up to 10 rows and 20 columns. Profiling uses up to 100 rows and 20 columns, and contract checks apply a locally configured not-null rule to that sample. Query history uses a table-name text match against Query Insights. It is not a complete or authoritative usage audit.

Open **Lineage** to explore an asset, compare upstream or downstream impact, or browse the platform map. The catalog refresh scans Fabric definitions and SQL view dependencies. A refresh also records which sources it could check. The graph can show earlier snapshot evidence or last successful evidence when a source is unavailable. Manual relationships and imports are stored in a local SQLite database outside the source tree. Set `CATALOG_LINEAGE_DB` to use another location.

Use **Refresh from Fabric** to scan on demand. Set a recurring interval under **Lineage → Workflow**, or start the server with `python3 server/catalog.py --lineage-interval 60`. The interval is in minutes and scheduled runs need the local server to stay active. Point-in-time views use continuous observations since this catalog began collecting them. Undated legacy relationships remain visible.

The Lineage page accepts three external inputs:

- **OpenLineage** completed events. Use `fabric://<workspace ID>` as the dataset namespace and the exact catalog asset ID as the dataset name.
- **dbt** manifests. Choose the default lakehouse or warehouse. Named databases are resolved within that workspace.
- **SQL query history** CSVs with `query` and time-zone-aware `observed_at` columns. Install the optional parser with `python3 -m pip install sqlglot==30.33.0` in the environment that runs the server. The import extracts table dependencies from supported T-SQL write statements.


## Architecture decision

Two shapes are possible. An on-demand API could assemble each response from Fabric REST, SQL, and monitoring queries. That would couple an asset page to several permissions, throttling limits, and retention windows. The selected design collects and normalizes metadata inside Fabric, then serves a persisted catalog from a dedicated OneLake Lakehouse. The browser calls one catalog interface and can display its freshness and coverage.

The initial reader can use the catalog Lakehouse SQL analytics endpoint through the Fabric App's read-only connector. A small server-side function can resolve bounded graph traversals and enforce catalog visibility where needed. The API signatures below are logical operations. A Fabric App function or typed connector can implement them.

## Collection sources

| Data | Source | What the source can prove |
| --- | --- | --- |
| Workspace items | Fabric REST List Items with pagination | Workspace and item IDs, names, and types. Start with an explicit workspace list. |
| Tables, views, and columns | SQL analytics endpoint and its catalog views for SQL-visible objects. Add OneLake Delta metadata where the source and collector identity support it. | Lakehouse or Warehouse membership, schemas, and SQL-visible table and column metadata. Record which surface supplied each result. |
| Pipeline definitions, notebooks, and BI assets | Item-type Get Definition APIs, including pipeline JSON, notebook definitions, PBIR and TMDL where accessible | Configured activity-to-notebook references, report-to-model references, Direct Lake table and source-column mappings when present. Definitions can be asynchronous, and access requirements vary by item type. For classic Power BI dashboards, use the tiles API where it exposes report or model IDs. |
| Run and activity history | Job Scheduler List Item Job Instances, then Pipeline Query Activity Runs for known pipeline run IDs. Collect Workspace Monitoring signals from Eventhouse where enabled. | Runs, activities, status and timing from supported sources. Monitoring collects after enablement. Job Scheduler exposes a limited recent history. |
| Runtime table access | Explicit events from selected notebooks or pipeline activities after actual reads or writes | Resolved inputs and outputs for a specific run. Record the asset, operation, timestamp, producer item and run or activity identifier. A job status alone provides no table-access evidence. |

The scheduled collector writes Delta tables through Spark. It maintains per-source checkpoints with a replay window for telemetry, uses idempotent merges, and records source status and observation time. It advances a checkpoint only after a successful write. A failed or partial scan preserves previous observations and reports incomplete coverage. Retire missing assets only after a successful complete scan for their scope. Retry rate-limited requests using the service's retry guidance.

## OneLake catalog model

| Delta table | Record and key |
| --- | --- |
| `assets` | One node per workspace item, table, view, or column. Use Workspace ID plus Item ID for items. For table and column keys, prefer a verified source-native ID when available, otherwise use a scoped qualified name and track renames only when evidence supports them. |
| `lineage_edges` | Typed relationship keyed by source asset, target asset, and relationship type. Use data-flow direction for data dependencies. For orchestration, use a separate `CALLS` relationship from pipeline to notebook. |
| `lineage_evidence` | The evidence behind an edge, with source, observed timestamp, optional definition revision, and optional run/activity ID. Distinguish declared, observed, and inferred relationships. Unresolved references remain explicit until the target can be matched. |
| `job_runs` | One run keyed by workspace, item, and native job instance ID. Store normalized status, original status, UTC start/end times, and any confirmed parent run reference. |
| `activity_runs` | One activity execution keyed by pipeline run and activity-run ID. Store activity name, type, status, timestamps, and a safe error summary. Join notebook runs by explicit correlation IDs where available. |
| `collection_status` | Last successful collection, checkpoint and completeness by workspace and source. Distinguish an empty successful response, missing permissions, and a disabled or unavailable source. |

Store normalized metadata and operational fields. Activity inputs and outputs, notebook source, SQL text, and error details can contain parameters or row data. Extract the required facts in the collector and omit raw payloads from the catalog by default.

## App read contract

| Operation | Result |
| --- | --- |
| `listAssets(workspaceId, query?, type?, cursor?)` | A page of visible assets and a continuation cursor. |
| `getAsset(assetId)` | Asset identity, type, description when present, OneLake or Fabric reference, and freshness. |
| `getLineage(assetId, direction, depth, asOf?)` | Bounded nodes and edges with evidence type, source, run reference when available, and a truncation indicator. For historical views, return only retained evidence available for the requested time. |
| `listRuns(assetId, from, to, cursor?)` | Paged runs for the item, including coverage for the requested time range. Applicable to supported runnable items. |
| `listRunActivities(runId, cursor?)` | Activity executions and links to correlated notebook runs where available. |

Use a scoped collector identity and test the chosen production identity against each connector. Catalog visibility is an explicit authorization rule. The collector's access does not establish what a signed-in viewer may see. Apply visibility to assets, edges, counts, and run details before returning results. If a read connector uses application identity, enforce user visibility separately from the source connection.

## Sandbox evidence

A read-only check in MMAH-sandbox reached all 15 pipeline Job Instances endpoints and returned three completed runs. Query Activity Runs returned five activity records across those runs, including a Notebook activity. The Monitoring Items endpoint returned an empty list. These results support Job Scheduler plus Query Activity Runs as the first collector path. Runtime table access and production identity coverage remain to be validated.

## First slice

1. Collect the already verified MPDR report, semantic model and Lakehouse table into the catalog dataset. Validate their canonical IDs and compare the report-to-table path against the source definitions.
2. Add one sandbox pipeline and its notebook references. Capture one approved run with activity IDs. For one instrumented notebook, record its actual input and output table IDs. Validate that collecting the same payload twice produces a single run and activity record, without duplicate evidence.
3. Point the English preview's lineage and run panels at the read contract. Verify as a catalog reader that a forbidden asset and its run details are filtered from results.

## References

- [Fabric item management](https://learn.microsoft.com/en-us/rest/api/fabric/articles/item-management/item-management-overview)
- [OneLake Delta metadata API](https://learn.microsoft.com/en-us/fabric/onelake/table-apis/delta-table-apis-overview)
- [Pipeline definitions and activity runs](https://learn.microsoft.com/en-us/fabric/data-factory/pipeline-rest-api-capabilities)
- [Job Scheduler history](https://learn.microsoft.com/en-us/rest/api/fabric/core/job-scheduler/list-item-job-instances)
- [Workspace Monitoring](https://learn.microsoft.com/en-us/fabric/fundamentals/workspace-monitoring-overview)
- [Fabric App data connectors and authorization](https://learn.microsoft.com/en-us/fabric/apps/connectors)
- [Power BI dashboard tiles](https://learn.microsoft.com/en-us/rest/api/power-bi/dashboards/get-tiles-in-group)

### Interface design sources

The local preview uses the municipal landscape illustration from the [Ontario Ministry of Municipal Affairs and Housing page](https://www.ontario.ca/page/ministry-municipal-affairs-housing). Illustration source: Government of Ontario, © King's Printer for Ontario. The locally served Open Sans and Raleway Modified fonts come from the [Ontario Design System](https://designsystem.ontario.ca/components/detail/fonts-and-typography.html).

## Daily lineage refresh in Fabric

Use a scheduled Fabric Data Factory pipeline in the catalog workspace. Start with one run per day at 06:00 Toronto time and an on-demand run for troubleshooting. Keep runtime write evidence at its source by emitting it after a successful commit, then merge it into the catalog on the next refresh.

1. Inventory the approved workspaces and refresh OneLake and SQL table identities. Fetch item definitions in bounded batches, honor retry headers, and cache normalized evidence by definition hash.
2. Collect pipeline and notebook runs incrementally with a replay window. Extract explicit asset references from pipeline JSON, notebook code, semantic-model partitions, report bindings and dashboard tiles. Resolve each reference against canonical workspace, item and table IDs. Use the Power BI Scanner API for broader BI dependency coverage when tenant access is available.
3. Merge edges and evidence into the catalog Lakehouse. Publish the scan time and coverage per source. Retain the last successful evidence for a source when its refresh fails and flag that portion as stale. Publish a complete snapshot only after all required writes succeed.
4. Validate the schedule's execution identity against every scoped workspace and API. Monitor failed collections, stale workspaces and unresolved references in the catalog.

The preview can load a point-in-time local scan from `preview/lineage-snapshot.json`. The file contains edge IDs and evidence labels, without notebook source or table rows. Production scheduling and Delta persistence are separate from that local snapshot.

## Gold registration pilot

The pilot scope is configured by workspace and lakehouse ID in `registration/gold-scope.json`. The initial entry is lh_MPDR_gold. A physical table or view must appear in the catalog's SQL inventory to receive a registration status. Search Fabric assets offers registration, business metadata and column filters. Open **Registration** on a scoped result to inspect the published record or open the existing local register wizard with the physical target and columns prefilled. Wizard drafts stay local to each asset.

After Git approval, build a complete release from all approved version-1 register manifests. Supply the reviewed Git revision as the approval reference. Validate that the declared columns describe the Gold output before approval. The demo manifest currently has one Gold target per dataset. Run from the catalog project with the sibling Fabric register's npm dependencies installed:

```sh
python3 registration/publish.py --approval "$APPROVED_COMMIT" --output registration/published.json approved/*.yaml
```

The local reader picks up the atomic snapshot on the next catalog read. Set CATALOG_REGISTER_SNAPSHOT to override its location. For Fabric deployment, call `fabric_publish.publish(spark, snapshot)` from the publishing notebook with the metadata lakehouse attached as the default, using the parsed snapshot dictionary. Serialize publication jobs and publish the full approved set. The publisher writes three release-keyed Delta tables before switching dataset_register_current. Configure CATALOG_REGISTER_SQL_HOST and CATALOG_REGISTER_DATABASE on the catalog reader to use the metadata lakehouse SQL endpoint (dbo). Catalog refresh loads a consistent release and retains the previous in-memory release on failure. Trigger refresh after publication and during daily reconciliation.

For an existing indexed Gold target, `registration/check_gold.py --catalog-url URL --asset-id ID` exits unsuccessfully for missing registration, stale registration metadata, drift, or missing documentation. Enable enforcement in the Gold promotion workflow only after validating the inventory freshness and staged output schema. For first-time publication, invoke the same gate with --staged-schema staged.json and CATALOG_REGISTER_SNAPSHOT pointing at the approved release. Supply the staged physical workspaceId, parentId, schema, table name (name), type, and columns with name and dataType.

## Registration before ingestion

Home and the main navigation open /register/ for a new dataset before any physical table exists. Standard onboarding captures the register manifest, including the source contract and planned load settings. Ad hoc requests follow the exception process. Submitting stores an immutable pending request in the local review inbox and returns a reference. The inbox is outside the source tree. Set CATALOG_INTAKE_DB to override its location.

Reviewers can list requests with `python3 server/intake.py` and export one with `python3 server/intake.py --export REFERENCE` for the existing Git review process. The exported JSON is also valid YAML. Only reviewed manifests enter the approved publisher. The published dataset_registration row contains ingestion_manifest_json with the complete versioned configuration, including record keys, format options, source schema, load mode and destinations. A metadata-driven ingestion pipeline should look up the dataset ID in the current approved release and stop before reading source data when no approved configuration exists. Gold reconciliation is a later check. The local inbox, Git approval and production pipeline execution are separate steps.
