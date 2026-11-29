import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import municipal_coverage as pilot


class CoverageTest(unittest.TestCase):
    def test_refresh_replaces_a_successful_read_and_retains_it_on_failure(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "coverage.json"
            codes = [20002]

            def read(source):
                if codes is None:
                    raise OSError("simulated source failure")
                return [[code] for code in codes]

            def update():
                pilot.refresh(path)
                return json.loads(path.read_text())["datasets"][0]

            with patch.object(pilot, "read_distinct", read):
                self.assertEqual(set(update()["matches"]), {"20002"})
                codes.append(19000)
                self.assertEqual(set(update()["matches"]), {"20002"})
                previous = update()
                self.assertEqual(set(previous["matches"]), {"20002"})
                codes = None
                failed = update()
                self.assertEqual(failed["matches"], previous["matches"])
                self.assertEqual(failed["checkedAt"], previous["checkedAt"])
                self.assertEqual(failed["status"], "stale")
                self.assertIn("failureReason", failed)
                codes = []
                recovered = update()
                self.assertEqual((recovered["status"], recovered["matches"]), ("current", {}))

    def test_sql_storage_failure_is_reported_until_a_successful_read(self):
        source = pilot.SOURCE
        error_payload = json.dumps({"issue": "SQL read failed", "code": "EREQUEST", "number": 7451})
        with patch.object(pilot.catalog, "endpoint", return_value="example.invalid"), \
                patch.object(pilot.catalog, "sql_token", return_value="test"), \
                patch.object(pilot.subprocess, "run") as run:
            run.return_value.stdout = error_payload
            failed = pilot.refresh_source(source, None, pilot.read_distinct, "first")
            self.assertEqual(failed["status"], "unavailable")
            self.assertIn("7451", failed["failureReason"])
            self.assertIsNone(failed["checkedAt"])
            run.return_value.stdout = '{"rows":[]}'
            recovered = pilot.refresh_source(source, failed, pilot.read_distinct, "second")
            self.assertEqual(recovered["status"], "current")
            self.assertNotIn("failureReason", recovered)


if __name__ == "__main__":
    unittest.main()
