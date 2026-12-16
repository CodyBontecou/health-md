#!/usr/bin/env python3
"""Require every selected native smoke case to execute once and pass (one retry allowed)."""

import argparse
import json
import os
from pathlib import Path
import subprocess


def verify(document, expected):
    if not expected or len(expected) != len(set(expected)):
        raise ValueError("Expected test identities must be nonempty and unique")
    found = []
    flaky = []

    def verdict(node):
        # xcodebuild -retry-tests-on-failure records each attempt as a Repetition
        # child. A case whose final attempt passed is a pass that needed a retry.
        repetitions = [child.get("result") for child in node.get("children", [])
                       if child.get("nodeType") == "Repetition"]
        if repetitions and repetitions[-1] == "Passed" and "Failed" in repetitions[:-1]:
            return "Passed", True
        return node.get("result"), False

    def walk(nodes):
        for node in nodes:
            if node.get("nodeType") == "Test Case":
                identity = node.get("nodeIdentifier", "").removesuffix("()")
                result, retried = verdict(node)
                found.append((identity, result))
                if retried:
                    flaky.append(identity)
            walk(node.get("children", []))

    walk(document.get("testNodes", []))
    if sorted(identity for identity, _ in found) != sorted(expected):
        raise ValueError(f"Native test inventory mismatch: expected {expected!r}; found {[identity for identity, _ in found]!r}")
    failed = [identity for identity, result in found if result != "Passed"]
    if failed:
        raise ValueError(f"Native tests failed, skipped or lacked a passing verdict: {failed!r}")
    return len(found), flaky


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("expected", nargs="+")
    args = parser.parse_args()
    document = json.loads(subprocess.check_output(
        ["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", str(args.bundle)],
        text=True, timeout=15,
    ))
    count, flaky = verify(document, args.expected)
    print(f"Verified {count} native smoke tests executed and passed")
    if flaky:
        report_flaky(flaky)


def report_flaky(flaky):
    print("Passed only on retry: " + ", ".join(flaky))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as stream:
            stream.write("### Tests that passed only on retry (xcodebuild)\n\n")
            stream.writelines(f"- `{identity}`\n" for identity in flaky)
            stream.write("\n")


if __name__ == "__main__":
    main()
