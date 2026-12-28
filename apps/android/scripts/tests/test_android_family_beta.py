#!/usr/bin/env python3
"""Guard the manual Android family beta workflow (closed track "Family beta" only).

Runs the workflow's input-validation script and the phone uploader's track guard locally; nothing
here dispatches a workflow, reads signing material, or calls Google Play.
"""
from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[4]
WORKFLOW = ROOT / ".github/workflows/android-family-beta.yml"
UPLOADER = ROOT / "apps/android/scripts/upload-google-play-phone-release.sh"
GOOD = {"TRACK": "Family beta", "VERSION_CODE": "57", "VERSION_NAME": "4.90.0",
        "RELEASE_NOTES": "Health.md Cloud now lives at cloud.healthmd.app."}
GRADLE = """val playReleaseCode = providers.gradleProperty("healthmd.playVersionCode")
val myselfMdProductionBaseUrl = "https://cloud.healthmd.app"
"""


def load() -> dict:
    return yaml.safe_load(WORKFLOW.read_text())


def step(job: str, name: str) -> dict:
    return next(s for s in load()["jobs"][job]["steps"] if s.get("name") == name)


class FamilyBetaWorkflowTest(unittest.TestCase):
    def validate(self, gradle: str = GRADLE, ref: str = "cloud", **overrides: str) -> subprocess.CompletedProcess:
        script = step("resolve", "Validate track, version, notes and production Health.md Cloud")["run"]
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            origin = base / "origin"
            (origin / "apps/android/app").mkdir(parents=True)
            git = ["git", "-c", "user.name=QA", "-c", "user.email=qa@example.invalid"]
            subprocess.run(["git", "init", "-q", "-b", "main"], cwd=origin, check=True)
            subprocess.run(git + ["commit", "-q", "--allow-empty", "-m", "main"], cwd=origin, check=True)
            subprocess.run(["git", "checkout", "-q", "-b", "cloud"], cwd=origin, check=True)
            (origin / "apps/android/app/build.gradle.kts").write_text(gradle)
            subprocess.run(["git", "add", "."], cwd=origin, check=True)
            subprocess.run(git + ["commit", "-q", "-m", "cloud"], cwd=origin, check=True)
            self.cloud_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=origin, check=True,
                                            capture_output=True, text=True).stdout.strip()
            self.main_sha = subprocess.run(["git", "rev-parse", "main"], cwd=origin, check=True,
                                           capture_output=True, text=True).stdout.strip()
            subprocess.run(["git", "checkout", "-q", "main"], cwd=origin, check=True)
            root = base / "work"
            subprocess.run(["git", "clone", "-q", "-b", "main", str(origin), str(root)], check=True)
            if ref == "<cloud-sha>":
                ref = self.cloud_sha
            elif ref == "<main-sha>":
                ref = self.main_sha
            output = base / "github-output"
            env = {**os.environ, **GOOD, **overrides, "SOURCE_REF": ref, "GITHUB_OUTPUT": str(output)}
            result = subprocess.run(["bash", "-c", script], cwd=root, env=env,
                                    capture_output=True, text=True)
            result.output = output.read_text() if output.exists() else ""  # type: ignore[attr-defined]
            return result

    def test_dispatch_only_with_family_beta_defaults(self) -> None:
        workflow = load()
        trigger = workflow.get("on", workflow.get(True))
        self.assertEqual({"workflow_dispatch"}, set(trigger))
        inputs = trigger["workflow_dispatch"]["inputs"]
        self.assertEqual("cloud", inputs["ref"]["default"])
        self.assertEqual("Family beta", inputs["track"]["default"])
        self.assertEqual("4.90.0", inputs["version_name"]["default"])
        self.assertIn("cloud.healthmd.app", inputs["release_notes"]["default"])
        self.assertLessEqual(len(inputs["release_notes"]["default"]), 500)

    def test_accepts_family_beta_inputs(self) -> None:
        result = self.validate()
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertIn("version_code=57", result.output)  # type: ignore[attr-defined]
        self.assertIn("version=4.90.0", result.output)  # type: ignore[attr-defined]

    def test_refuses_other_tracks(self) -> None:
        for track in ("internal", "production", "alpha", "beta", "qa", "family beta", "Family beta "):
            with self.subTest(track=track):
                self.assertNotEqual(0, self.validate(TRACK=track).returncode)

    def test_refuses_used_or_invalid_version_codes(self) -> None:
        for code in ("56", "54", "1", "0", "-57", "57a", "1000000", ""):
            with self.subTest(code=code):
                self.assertNotEqual(0, self.validate(VERSION_CODE=code).returncode)

    def test_refuses_names_outside_the_beta_train(self) -> None:
        for name in ("3.5.11", "4.1.6", "4.90", "4.91.0", "4.90.01"):
            with self.subTest(name=name):
                self.assertNotEqual(0, self.validate(VERSION_NAME=name).returncode)

    def test_refuses_empty_or_long_notes(self) -> None:
        self.assertNotEqual(0, self.validate(RELEASE_NOTES="  ").returncode)
        self.assertNotEqual(0, self.validate(RELEASE_NOTES="x" * 501).returncode)

    def test_resolves_cloud_branch_and_commits_on_cloud_only(self) -> None:
        result = self.validate()
        self.assertIn(f"release_sha={self.cloud_sha}", result.output)  # type: ignore[attr-defined]
        result = self.validate(ref="<cloud-sha>")
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        for ref in ("main", "<main-sha>", "cloud-missing", "refs/heads/cloud", "cloud;id", "v4.1.5"):
            with self.subTest(ref=ref):
                self.assertNotEqual(0, self.validate(ref=ref).returncode)

    def test_refuses_source_without_production_cloud_or_version_override(self) -> None:
        self.assertNotEqual(0, self.validate(gradle=GRADLE.replace("cloud.healthmd.app", "myself.md")).returncode)
        self.assertNotEqual(0, self.validate(gradle=GRADLE.replace("healthmd.playVersionCode", "x")).returncode)

    def test_upload_job_targets_only_family_beta_with_main_tooling(self) -> None:
        job = load()["jobs"]["publish-family-beta"]
        self.assertEqual("google-play", job["environment"])
        self.assertEqual("android-google-play-mutation", job["concurrency"]["group"])
        checkout = job["steps"][0]
        self.assertEqual("${{ github.sha }}", checkout["with"]["ref"])
        upload = step("publish-family-beta", 'Upload phone bundle to closed testing "Family beta"')["env"]
        self.assertEqual("Family beta", upload["PHONE_PLAY_TRACK"])
        self.assertEqual("completed", upload["PLAY_RELEASE_STATUS"])
        self.assertTrue(upload["CONFIRM_PLAY_PHONE_UPLOAD"].startswith("com.healthmd.android:Family beta:"))
        self.assertEqual("google-play-qa", load()["jobs"]["build-signed-phone"]["environment"])
        self.assertNotIn("contents: write", WORKFLOW.read_text())


class UploaderTrackGuardTest(unittest.TestCase):
    def run_uploader(self, track: str) -> subprocess.CompletedProcess:
        with tempfile.TemporaryDirectory() as temp:
            env = {**os.environ, "PLAY_RELEASE_ROOT": temp, "PLAY_ACCESS_TOKEN": "unused",
                   "PHONE_VERSION_CODE": "57", "PHONE_PLAY_TRACK": track,
                   # A deliberate confirmation mismatch: the run stops before any Play request.
                   "CONFIRM_PLAY_PHONE_UPLOAD": "mismatch"}
            return subprocess.run(["bash", str(UPLOADER)], env=env, capture_output=True, text=True)

    def test_publish_rerun_downloads_the_bundle_the_build_attempt_uploaded(self) -> None:
        jobs = load()["jobs"]
        build = jobs["build-signed-phone"]
        self.assertEqual(build["outputs"]["bundle_artifact"], "${{ steps.bundle-name.outputs.name }}")
        self.assertIn("github.run_attempt", step("build-signed-phone", "Name the signed bundle artifact")["env"]["BUNDLE_ARTIFACT"])
        self.assertEqual(step("build-signed-phone", "Retain signed family beta bundle")["with"]["name"],
                         "${{ steps.bundle-name.outputs.name }}")
        download = step("publish-family-beta", "Download exact signed family beta bundle")["with"]["name"]
        self.assertEqual(download, "${{ needs.build-signed-phone.outputs.bundle_artifact }}")
        self.assertNotIn("run_attempt", download)

    def test_refuses_tracks_outside_the_allowlist(self) -> None:
        for track in ("production", "alpha", "beta", "qa", "wear:internal", "family beta"):
            with self.subTest(track=track):
                result = self.run_uploader(track)
                self.assertNotEqual(0, result.returncode)
                self.assertIn("track must be internal or", result.stderr)

    def test_allows_internal_and_family_beta(self) -> None:
        for track in ("internal", "Family beta"):
            with self.subTest(track=track):
                result = self.run_uploader(track)
                self.assertNotEqual(0, result.returncode)
                self.assertNotIn("track must be internal or", result.stderr)
                self.assertIn(f"CONFIRM_PLAY_PHONE_UPLOAD=com.healthmd.android:{track}:57", result.stderr)


if __name__ == "__main__":
    unittest.main()
