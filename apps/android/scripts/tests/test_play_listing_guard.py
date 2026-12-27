from __future__ import annotations

import importlib.util
import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "play-listing-guard.py"
SPEC = importlib.util.spec_from_file_location("play_listing_guard", SCRIPT_PATH)
assert SPEC and SPEC.loader
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)


def listing(title: str, short: str, full: str) -> dict[str, str]:
    return {"title": title, "shortDescription": short, "fullDescription": full}


class PlayListingGuardTest(unittest.TestCase):
    old = listing("App – Old", "Old short.", "Old full.")
    new = listing("App – New", "New short.", "New full.")
    aso = listing("App – Old", "ASO short.", "Old full.")

    def test_live_equal_to_repo_needs_no_update(self) -> None:
        self.assertEqual(guard.decide(dict(self.new), self.new, self.old), ("same", []))

    def test_repo_change_over_previous_release_text_is_sent(self) -> None:
        self.assertEqual(guard.decide(dict(self.old), self.new, self.old), ("update", []))

    def test_no_live_listing_is_sent(self) -> None:
        self.assertEqual(guard.decide(None, self.new, self.old), ("update", []))

    def test_live_text_from_neither_version_blocks_the_promotion(self) -> None:
        self.assertEqual(guard.decide(dict(self.aso), self.old, self.old), ("drift", ["shortDescription"]))

    def test_trailing_newlines_do_not_count_as_changes(self) -> None:
        live = {key: value + "\n" for key, value in self.new.items()}
        self.assertEqual(guard.decide(live, self.new, self.old), ("same", []))

    def test_cli_reads_directories_and_exits_nonzero_on_drift(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name, values in (("repo", self.old), ("previous", self.old)):
                directory = root / name
                directory.mkdir()
                for field, filename in guard.FIELDS.items():
                    (directory / filename).write_text(values[field] + "\n", encoding="utf-8")
            live = root / "live.json"
            live.write_text(json.dumps(self.aso), encoding="utf-8")
            stderr = io.StringIO()
            with redirect_stdout(io.StringIO()), redirect_stderr(stderr):
                code = guard.main(["--live", str(live), "--repo", str(root / "repo"), "--previous", str(root / "previous")])
            self.assertEqual(code, 1)
            self.assertIn("shortDescription", stderr.getvalue())

            out = io.StringIO()
            with redirect_stdout(out):
                code = guard.main(["--live", str(root / "missing.json"), "--repo", str(root / "repo")])
            self.assertEqual((code, out.getvalue().strip()), (0, "update"))


if __name__ == "__main__":
    unittest.main()
