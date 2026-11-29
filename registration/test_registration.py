import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import importlib.util

from publish import build
from check_gold import check

path = Path(__file__).resolve().parents[1] / "server/registration.py"
spec = importlib.util.spec_from_file_location("catalog_registration", path)
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class RegistrationTests(unittest.TestCase):
    def test_physical_matching_and_publication_gate(self):
        scope = json.loads((reader.DIRECTORY / "gold-scope.json").read_text())
        pilot = scope[0]
        config = {"dataset_id": "example", "layer_locations": {"gold": pilot["lakehouse"] + ".dbo.sample"}}
        column = {"name": "town", "description_en": "Municipality", "type": "string", "personal_information": False}
        manifest = {"manifest_version": 1, "dataset_config": config, "dataset_columns": [column]}
        release = build([manifest], scope, "reviewed-revision")
        asset = {"name": "sample", "workspaceId": pilot["workspaceId"], "parentId": pilot["lakehouseId"],
                 "type": "Table", "schema": "dbo", "columns": [{"name": "town", "dataType": "varchar"}]}
        with TemporaryDirectory() as tmp, patch.dict(os.environ, {"CATALOG_REGISTER_SNAPSHOT": tmp + "/release.json",
                                                                  "CATALOG_REGISTER_SQL_HOST": ""}):
            self.assertEqual(next(reader.attach([asset]))["registration"]["status"], "Registration unknown")
            Path(tmp, "release.json").write_text(json.dumps(release))
            check(next(reader.attach([asset])))
            for changed in (dict(asset, name="missing"), dict(asset, columns=[]), dict(asset, workspaceId="elsewhere")):
                with self.assertRaises(ValueError):
                    check(next(reader.attach([changed])))
        with self.assertRaises(ValueError):
            build([manifest, manifest], scope, "revision")
