"""Checks the reference model against every synthetic vector."""
import json
from pathlib import Path
import unittest

import reference

HERE = Path(__file__).resolve().parent
VECTORS = json.loads((HERE / "vectors" / "automation-runs-v1.json").read_text())
SCHEMA = json.loads((HERE / "automation-run.schema.json").read_text())


class AutomationRunVectorTests(unittest.TestCase):
    def test_classify(self):
        for case in VECTORS["classify"]:
            with self.subTest(case["name"]):
                self.assertEqual(reference.classify(case["artifacts"]), case["expected"])

    def test_records(self):
        for case in VECTORS["records"]:
            with self.subTest(case["name"]):
                if case["valid"]:
                    reference.validate(case["record"])
                else:
                    with self.assertRaises(ValueError):
                        reference.validate(case["record"])

    def test_store(self):
        for case in VECTORS["store"]:
            with self.subTest(case["name"]):
                store = {}
                for step in case["steps"]:
                    if step["op"] == "put":
                        store = reference.store_put(store, step["record"])
                    else:
                        store = reference.store_delete_automation(store, step["automation_id"])
                ids = {key: [run["run_id"] for run in runs] for key, runs in store.items()}
                self.assertEqual(ids, case["expected"])

    def test_titles(self):
        for case in VECTORS["titles"]:
            with self.subTest(case["name"]):
                self.assertEqual(reference.title(case["record"]), case["title"])

    def test_schema_enums_match_reference(self):
        props = SCHEMA["properties"]
        self.assertEqual(tuple(props["trigger"]["enum"]), reference.TRIGGERS)
        self.assertEqual(tuple(props["destination"]["enum"]), reference.DESTINATIONS)
        self.assertEqual(tuple(props["outcome"]["enum"]), reference.OUTCOMES)
        self.assertEqual(set(props["fix"]["enum"]), set(reference.FIX_BY_OUTCOME.values()))
        self.assertEqual(props["unsent_dates"]["maxItems"], reference.MAX_LISTED_UNSENT_DATES)
        self.assertEqual(set(SCHEMA["required"]),
                         set(VECTORS["records"][0]["record"]))

    def test_vectors_are_health_free(self):
        allowed = set(SCHEMA["properties"]) | {"note_from_newer_app"}
        for case in VECTORS["records"] + VECTORS["titles"]:
            self.assertLessEqual(set(case["record"]), allowed, case["name"])


if __name__ == "__main__":
    unittest.main()
