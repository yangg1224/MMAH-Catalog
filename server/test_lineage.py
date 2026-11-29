import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import lineage
import lineage_imports


class LineageTest(unittest.TestCase):
    def setUp(self):
        storage = tempfile.TemporaryDirectory()
        self.addCleanup(storage.cleanup)
        environment = patch.dict(os.environ, {"CATALOG_LINEAGE_DB": storage.name + "/lineage.sqlite"})
        environment.start()
        self.addCleanup(environment.stop)
        self.assets = [
            {"id": "lake", "workspaceId": "workspace", "name": "Lake", "type": "Lakehouse"},
            {"id": "table", "workspaceId": "workspace", "parentId": "lake", "schema": "dbo",
             "name": "source", "type": "Table", "columns": [{"name": "postal"}]},
            {"id": "view", "workspaceId": "workspace", "parentId": "lake", "schema": "dbo",
             "name": "target", "type": "View", "columns": [{"name": "postcode"}]},
            {"id": "model", "workspaceId": "workspace", "name": "Model", "type": "SemanticModel"},
        ]

    def test_definition_scan_records_mappings_and_retains_a_failed_source(self):
        definition = {"model": {
            "expressions": [{"name": "DirectLake", "expression": 'Source = Sql.Database("endpoint", "Lake")'}],
            "tables": [{"name": "Model table", "partitions": [{"source": {
                "type": "entity", "expressionSource": "DirectLake", "entityName": "source", "schemaName": "dbo"}}],
                "columns": [{"name": "Post code", "sourceColumn": "POSTAL"}]}],
        }}
        with ThreadPoolExecutor() as pool:
            scan, status, checked = lineage.collect(
                self.assets, pool, None, lambda _: {"model.bim": json.dumps(definition)}, [],
                [(self.assets[0], [["dbo", "target", None, "dbo", "source"]])])
            lineage.observe(scan, checked, status["scannedAt"])
            pairs = {(edge["from"], edge["to"]): edge.get("columns", []) for edge in scan}
            self.assertEqual(pairs, {("table", "model"): [{"from": "postal", "to": "Model table.Post code"}],
                                     ("table", "view"): []})

            def unavailable(_):
                raise RuntimeError("Access unavailable")

            updated, status, checked = lineage.collect(self.assets, pool, None, unavailable, scan)
            lineage.observe(updated, checked, status["scannedAt"])
            self.assertEqual(status["failed"], 1)
            self.assertTrue(updated[0]["stale"])
            self.assertEqual(updated[0]["firstObservedAt"], scan[0]["firstObservedAt"])

    def test_dbt_import_and_manual_edit_have_independent_evidence(self):
        lineage.save({"from": "table", "to": "view", "columns": [{"from": "postal", "to": "postcode"}]}, self.assets)
        manifest = {"metadata": {"generated_at": "2026-11-23T17:12:00Z"},
                    "nodes": {"model.target": {"resource_type": "model", "alias": "target", "schema": "dbo",
                                               "depends_on": {"nodes": ["source.input"]}}},
                    "sources": {"source.input": {"schema": "dbo", "identifier": "source"}}}
        for _ in range(2):
            stats = lineage_imports.import_records("dbt", json.dumps(manifest), "lake", self.assets)
            self.assertEqual(stats, {"resolved": 1, "unresolved": 0})
        lineage.save({"from": "table", "to": "view", "remove": True}, self.assets)
        self.assertEqual([entry["label"] for entry in lineage.entries()], ["dbt manifest"])

    def test_dashboard_and_dataflow_links_use_visible_catalog_targets(self):
        assets = self.assets[:3] + [
            {"id": item, "workspaceId": "workspace", "name": item, "type": kind}
            for item, kind in (("report", "Report"), ("dashboard", "Dashboard"), ("flow", "Dataflow"))
        ]
        with ThreadPoolExecutor() as pool:
            scan, _, _ = lineage.collect(
                assets, pool, None, None, [],
                dashboard_tiles=lambda *_: [{"reportId": "report"}, {"reportId": "hidden"}],
                dataflow_destinations=lambda *_: ["lake", "hidden"])
        self.assertEqual({(edge["from"], edge["to"]) for edge in scan},
                         {("report", "dashboard"), ("flow", "lake")})


if __name__ == "__main__":
    unittest.main()
