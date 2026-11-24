#!/usr/bin/env python3
"""Deterministic checks of both store release workflows (no native/store work)."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

from workflow_policy import ROOT, context, permitted, render, workflow

RELEASES = ("release-ios.yml", "release-macos.yml")


class AppleReleasePolicyTests(unittest.TestCase):
    def test_rejected_publications_never_resolve_or_qualify(self):
        for name in RELEASES:
            caller = workflow(name)
            for tag, author in (("healthmd-cli/v1.2.3", "human"),
                                ("android/v1.9.1", "human"),
                                ("v3.0", "github-actions[bot]"),
                                ("v3.0", "healthmd-release[bot]")):
                event = context(caller["name"], event="release", tag=tag, author=author)
                for job in ("resolve-release-sha", "qualify", "release"):
                    with self.subTest(workflow=name, tag=tag, author=author, job=job):
                        self.assertFalse(permitted(caller["jobs"][job], event),
                                         "ineligible publications must not allocate Apple runners")

    def test_manual_and_human_apple_release_paths_remain_eligible(self):
        for name in RELEASES:
            caller = workflow(name)
            for event in (context(caller["name"], release_tag="v3.0"),
                          context(caller["name"], event="release", tag="v3.0")):
                for job in ("resolve-release-sha", "qualify", "release"):
                    with self.subTest(workflow=name, event=event["github"]["event_name"], job=job):
                        self.assertTrue(permitted(caller["jobs"][job], event))

    def test_portable_qualification_checks_out_and_verifies_the_release_sha(self):
        wrapper = workflow("apple-ci.yml")["jobs"]["test"]
        self.assertEqual(wrapper["uses"], "./.github/workflows/ci.yml")
        event = context("Apple Release iOS", release_tag="v3.0")
        release_sha = "a" * 40
        event["inputs"]["release_sha"] = release_sha
        event["inputs"]["release_sha"] = render(wrapper["with"]["release_sha"], event)
        job = workflow("ci.yml")["jobs"]["test"]
        self.assertEqual(render(job["env"]["SOURCE_REVISION"], event), release_sha)

        checkout = job["steps"][0]["run"]
        self.assertIn('origin "$SOURCE_REVISION"', checkout)
        self.assertIn('git checkout -q --detach FETCH_HEAD', checkout)
        self.assertIn('test "$(git rev-parse HEAD)" = "$SOURCE_REVISION"', checkout)
        receipt_gate = job["steps"][-1]
        self.assertEqual(receipt_gate["env"]["HEALTHMD_CI_SOURCE_SHA"], "${{ env.SOURCE_REVISION }}")

    def test_portable_ci_covers_workflow_changes_and_requires_the_receipt_gate(self):
        ci = workflow("ci.yml")
        for event in ("pull_request", "push"):
            self.assertIn(event, ci["on"])
            self.assertNotIn("paths", ci["on"][event] or {})
            self.assertNotIn("paths-ignore", ci["on"][event] or {})
        job = ci["jobs"]["test"]
        self.assertNotIn("continue-on-error", job)
        steps = job["steps"]
        run_groups = next(step for step in steps if step.get("run") == "python3 scripts/ci/run.py")
        self.assertNotIn("if", run_groups)
        self.assertNotIn("continue-on-error", run_groups)
        receipt_gate = steps[-1]
        self.assertEqual(receipt_gate["run"], "python3 scripts/ci/verify_run.py")
        self.assertEqual(receipt_gate["if"], "${{ !cancelled() }}")
        self.assertNotIn("continue-on-error", receipt_gate)

    def test_reusable_release_qualification_always_requests_full_apple_checks(self):
        action = yaml.load((ROOT / ".github/actions/component-changes/action.yml").read_text(), Loader=yaml.BaseLoader)
        script = action["runs"]["steps"][0]["run"]
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "outputs"
            for event in ("release", "workflow_dispatch", "workflow_call"):
                output.write_text("")
                result = subprocess.run(["bash", "-e", "-o", "pipefail", "-c", script], capture_output=True,
                                        text=True, env={**os.environ, "EVENT_NAME": event, "COMPONENT": "Apple CI",
                                                       "GITHUB_OUTPUT": str(output)})
                with self.subTest(event=event):
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(output.read_text().strip(), "run=true")

    def test_archive_and_publication_are_surrounded_by_source_guards(self):
        for name in RELEASES:
            steps = workflow(name)["jobs"]["release"]["steps"]
            names = [step["name"] for step in steps]
            archive = next(i for i, step in enumerate(steps) if "xcodebuild archive" in step.get("run", ""))
            with self.subTest(workflow=name):
                self.assertEqual(names[archive - 1], "Verify qualified source before archive")
                self.assertEqual(names[archive + 1], "Verify qualified source after archive")
                upload = next(i for i, label in enumerate(names) if label.startswith("Upload "))
                self.assertEqual(names[upload - 1], "Verify qualified source before publication")
                self.assertTrue(all("gh release create" not in step.get("run", "") for step in steps))
                for step in steps:
                    if step["name"].startswith("Verify qualified source"):
                        self.assertNotIn("if", step)
                        self.assertIn("apple-release-source.py\" verify", step["run"])

    def test_draft_release_preflight_has_push_access(self):
        for name in RELEASES:
            with self.subTest(workflow=name):
                self.assertEqual(
                    workflow(name)["jobs"]["resolve-release-sha"]["permissions"]["contents"],
                    "write",
                    "GitHub hides draft releases from tokens without push access",
                )

    def test_macos_asset_repair_disables_store_steps_and_keeps_draft_asset_attachment(self):
        caller = workflow("release-macos.yml")
        event = context(caller["name"], release_tag="v3.0")
        event["inputs"].update(skip_asc_upload=True, skip_asc_submit=True, dry_run=False)
        event["github"]["event"]["inputs"].update(skip_asc_upload="true", skip_asc_submit="true", dry_run="false")
        step = next(s for s in caller["jobs"]["resolve-release-sha"]["steps"] if s.get("id") == "resolve")
        self.assertEqual(render(step["env"]["RELEASE_ASSET_ONLY"], event), "true")
        steps = {s["name"]: s for s in caller["jobs"]["release"]["steps"]}
        for name in ("Build App Store pkg", "Upload pkg to App Store Connect", "Create ASC version and submit for review"):
            with self.subTest(step=name):
                self.assertFalse(permitted(steps[name], event))
        attach = steps["Attach macOS zip to GitHub release"]
        self.assertTrue(permitted(attach, event))
        self.assertNotIn("--draft=false", attach["run"])

    def test_existing_draft_is_required_before_qualification_not_created_after_upload(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            gh = root / "gh"
            gh.write_text("#!/usr/bin/env python3\nimport os, sys\n"
                          "assert sys.argv[1:3] == ['release', 'view']\n"
                          "print(os.environ['SYNTHETIC_RELEASE'])\n"
                          "sys.exit(int(os.environ.get('SYNTHETIC_EXIT', '0')))\n")
            gh.chmod(0o755)
            for name in RELEASES:
                caller = workflow(name)
                step = next(step for step in caller["jobs"]["resolve-release-sha"]["steps"]
                            if step["name"] == "Verify existing GitHub release record")
                event = context(caller["name"], release_tag="v3.0")
                event["steps"] = {"resolve": {"outputs": {"mode": "tag", "tag": "v3.0"}}}
                event["inputs"]["dry_run"] = False
                self.assertTrue(permitted(step, event))
                for trigger, draft, tag, status, accepted in (
                    ("workflow_dispatch", True, "v3.0", 0, True),
                    ("workflow_dispatch", False, "v3.0", 0, False),
                    ("workflow_dispatch", True, "v3.1", 0, False),
                    ("workflow_dispatch", True, "v3.0", 1, False),
                    ("release", False, "v3.0", 0, True),
                ):
                    env = {**os.environ, "PATH": str(root) + os.pathsep + os.environ["PATH"],
                           "RUNNER_TEMP": str(root), "GITHUB_REPOSITORY": "synthetic/repository",
                           "GITHUB_EVENT_NAME": trigger, "GH_TOKEN": "synthetic-not-a-secret",
                           "RELEASE_TAG": "v3.0", "SYNTHETIC_RELEASE": json.dumps({"tagName": tag, "isDraft": draft}),
                           "SYNTHETIC_EXIT": str(status)}
                    result = subprocess.run(["bash", "-e", "-o", "pipefail", "-c", step["run"]],
                                            capture_output=True, text=True, env=env)
                    with self.subTest(workflow=name, trigger=trigger, draft=draft, tag=tag, status=status):
                        self.assertEqual(result.returncode == 0, accepted, result.stderr)
                event["inputs"]["dry_run"] = True
                self.assertFalse(permitted(step, event))
                event["inputs"]["dry_run"] = False
                event["steps"]["resolve"]["outputs"]["mode"] = "branch"
                self.assertFalse(permitted(step, event))

    def test_recovery_archives_the_qualified_tag_sha_not_new_main(self):
        for name in RELEASES:
            caller = workflow(name)
            event = context(caller["name"], release_tag="v3.0")
            event["needs"] = {"resolve-release-sha": {"outputs": {"sha": "old-tag-sha"}}}
            qualified = render(caller["jobs"]["qualify"]["with"]["release_sha"], event)
            checkout = next(step for step in caller["jobs"]["release"]["steps"]
                            if step.get("uses", "").startswith("actions/checkout@"))
            archived = render(checkout.get("with", {}).get("ref", "${{ github.sha }}"), event)
            with self.subTest(workflow=name):
                self.assertEqual(qualified, "old-tag-sha")
                self.assertEqual(archived, qualified,
                                 "release_tag recovery uses newer workflow code, never newer product source")
                needs = caller["jobs"]["release"]["needs"]
                self.assertIn("resolve-release-sha", needs if isinstance(needs, list) else [needs])
                self.assertIn("qualify", needs if isinstance(needs, list) else [needs])


if __name__ == "__main__":
    unittest.main()
