"""Independent check of the shared export-hours window fixtures (zoneinfo, not the apps' code)."""
import json
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

FIXTURE = Path(__file__).resolve().parent / "export-hours/v1/fixtures/windows.json"
FMT = "%Y-%m-%dT%H:%M:%SZ"


def parse(value):
    return datetime.strptime(value, FMT).replace(tzinfo=timezone.utc)


def window(hours, file_date, time_zone):
    zone = ZoneInfo(time_zone)
    day = date.fromisoformat(file_date)
    start, end = hours["start_minute"], hours["end_minute"]
    crosses = end <= start
    start_day = day if hours["dated_by"] == "start" else day - timedelta(days=1 if crosses else 0)
    end_day = start_day + timedelta(days=1 if crosses else 0)

    def instant(d, minute):
        # fold=0: a repeated time takes its first occurrence; a missing time uses the offset
        # before the change, which moves it forward by the gap.
        return datetime(d.year, d.month, d.day, minute // 60, minute % 60, tzinfo=zone).astimezone(timezone.utc)

    return instant(start_day, start), instant(end_day, end)


class ExportHoursFixtureTests(unittest.TestCase):
    def setUp(self):
        self.fixture = json.loads(FIXTURE.read_text())

    def test_windows_match_zoneinfo(self):
        self.assertEqual(self.fixture["schema"], "healthmd.export_hours_windows")
        self.assertGreaterEqual(len(self.fixture["windows"]), 25)
        for case in self.fixture["windows"]:
            start, end = window(case["hours"], case["file_date"], case["time_zone"])
            with self.subTest(case["id"]):
                self.assertEqual(case["start"], start.strftime(FMT))
                self.assertEqual(case["end"], end.strftime(FMT))
                self.assertEqual(case["duration_seconds"], int((end - start).total_seconds()))

    def test_both_daylight_saving_changes_are_covered(self):
        by_id = {case["id"]: case for case in self.fixture["windows"]}
        self.assertEqual(by_id["us-spring-forward-all-day"]["duration_seconds"], 23 * 3600)
        self.assertEqual(by_id["us-fall-back-all-day"]["duration_seconds"], 25 * 3600)

    def test_consecutive_windows_neither_overlap_nor_leave_a_gap(self):
        for case in self.fixture["consecutive"]:
            first = date.fromisoformat(case["first_file_date"])
            previous_end = None
            for offset in range(case["days"]):
                day = (first + timedelta(days=offset)).isoformat()
                start, end = window(case["hours"], day, case["time_zone"])
                if previous_end is not None:
                    with self.subTest(case["id"], day=day):
                        self.assertEqual(start, previous_end)
                previous_end = end

    def test_completeness_cases(self):
        by_id = {case["id"]: case for case in self.fixture["windows"]}
        for item in self.fixture["completeness"]:
            end = parse(by_id[item["window"]]["end"])
            self.assertEqual(item["complete"], parse(item["now"]) >= end)


if __name__ == "__main__":
    unittest.main()
