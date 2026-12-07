"""Reject stale/empty/missing/skipped/failed retained JUnit results.

CI retries a failing JVM test once (Gradle test-retry plugin), which records each
attempt as its own <testcase>. A test passes when its only failure is followed by a
passing attempt; such tests are listed as flaky (and in the GitHub job summary).
"""
import argparse
import os
from pathlib import Path
import xml.etree.ElementTree as ET

MAX_ATTEMPTS = 2


def outcome(case):
    if case.find("skipped") is not None:
        return "skipped"
    if case.find("error") is not None or case.find("failure") is not None:
        return "failed"
    return "passed"


def verify(roots, required):
    attempts = {}
    for root in roots:
        files = list(Path(root).rglob("*.xml"))
        if not files:
            raise ValueError(f"No test XML in {root}")
        for file in files:
            for case in ET.parse(file).getroot().iter("testcase"):
                identity = f"{case.get('classname')}#{case.get('name')}"
                attempts.setdefault(identity, []).append(outcome(case))
    if not attempts:
        raise ValueError("Empty, skipped or failed test inventory")
    flaky = []
    for identity, results in attempts.items():
        if results == ["passed"]:
            continue
        if (len(results) <= MAX_ATTEMPTS and results[-1] == "passed"
                and all(result == "failed" for result in results[:-1])):
            flaky.append(identity)
            continue
        raise ValueError(f"Empty, skipped or failed test inventory: {identity} {results}")
    for identity in required:
        if identity not in attempts:
            raise ValueError(f"Expected exactly one {identity}")
    print(f"Verified {len(attempts)} passing JUnit cases")
    return len(attempts), sorted(flaky)


def report_flaky(flaky):
    print("Passed only on retry: " + ", ".join(flaky))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as stream:
            stream.write("### Tests that passed only on retry (Gradle)\n\n")
            stream.writelines(f"- `{identity}`\n" for identity in flaky)
            stream.write("\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("roots", nargs="+")
    parser.add_argument("--require", action="append", default=[])
    args = parser.parse_args()
    _, flaky = verify(args.roots, args.require)
    if flaky:
        report_flaky(flaky)
