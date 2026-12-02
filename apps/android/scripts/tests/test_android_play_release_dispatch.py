#!/usr/bin/env python3
"""Guard the dispatch-driven Play release (isobot Play release contract v1).

Runs the workflow's own step scripts against local Git repositories; nothing here dispatches a
workflow, pushes to GitHub, reads signing material, or calls Google Play.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[4]
WORKFLOWS = ROOT / ".github/workflows"
DISPATCH = WORKFLOWS / "android-play-release.yml"
TAG_RELEASE = WORKFLOWS / "android-release.yml"
GRADLE = ROOT / "apps/android/app/build.gradle.kts"
SCRIPTS = ROOT / "apps/android/scripts"
RESOLVER = SCRIPTS / "resolve-phone-release-tag.sh"


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text())


def step(workflow: dict, job: str, name: str) -> dict:
    return next(s for s in workflow["jobs"][job]["steps"] if s.get("name") == name)


class Repo:
    """A local repository with a bare origin, enough to run release step scripts."""

    def __init__(self, temp: Path, version_name: str = "3.5.8", version_code: int = 54) -> None:
        self.temp = temp
        self.path = temp / "repo"
        android = self.path / "apps/android"
        (android / "scripts").mkdir(parents=True)
        (android / "app").mkdir()
        shutil.copy(SCRIPTS / "validate-phone-release-tag.py", android / "scripts")
        shutil.copy(RESOLVER, android / "scripts")
        shutil.copy(ROOT / "apps/android/release-scope.json", android)
        (android / "CHANGELOG.android.md").write_text("# Changelog\n\n## [3.5.9]\n- Notes\n")
        self.write_gradle(version_name, version_code)
        self.git("init", "-b", "main")
        self.git("config", "user.name", "QA")
        self.git("config", "user.email", "qa@example.invalid")
        self.git("add", ".")
        self.git("commit", "-m", "source")
        self.origin = temp / "origin.git"
        subprocess.run(["git", "clone", "--bare", str(self.path), str(self.origin)],
                       check=True, capture_output=True)
        self.git("remote", "add", "origin", str(self.origin))
        self.git("fetch", "origin")

    def write_gradle(self, version_name: str, version_code: int) -> None:
        (self.path / "apps/android/app/build.gradle.kts").write_text(
            f'versionCode = {version_code}\nversionName = "{version_name}"\n'
            "playReleaseCode?.let { versionCode = it }\n")

    def git(self, *args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=self.path, stderr=subprocess.DEVNULL,
                                       text=True).strip()

    def run(self, script: str, env: dict[str, str], cwd: Path | None = None) -> subprocess.CompletedProcess:
        base = {**os.environ, "RUNNER_TEMP": str(self.temp), "GITHUB_OUTPUT": str(self.temp / "output"),
                "GITHUB_STEP_SUMMARY": str(self.temp / "summary"), "GITHUB_REPOSITORY": "owner/repo",
                "GITHUB_SERVER_URL": "https://github.com", "GITHUB_RUN_ID": "7", "GITHUB_RUN_ATTEMPT": "1"}
        return subprocess.run(["bash", "-eo", "pipefail", "-c", script], cwd=cwd or self.path,
                              env={**base, **env}, capture_output=True, text=True)


class ContractInterfaceTest(unittest.TestCase):
    def test_name_run_name_trigger_inputs_and_concurrency(self) -> None:
        text = DISPATCH.read_text()
        workflow = load(DISPATCH)
        self.assertEqual("Android Play release", workflow["name"])
        self.assertIn('run-name: "Android Play release ${{ inputs.version_name }} '
                      '(${{ inputs.version_code }}) ${{ inputs.isobot_id }}"', text)
        triggers = workflow[True]  # PyYAML reads the bare `on` key as True.
        self.assertEqual(["workflow_dispatch"], list(triggers))
        inputs = triggers["workflow_dispatch"]["inputs"]
        self.assertEqual({"version_code": True, "version_name": True, "release_notes": False, "isobot_id": False},
                         {name: spec["required"] for name, spec in inputs.items()})
        self.assertEqual({"string"}, {spec["type"] for spec in inputs.values()})
        self.assertEqual({"group": "android-play-release", "cancel-in-progress": False}, workflow["concurrency"])
        self.assertEqual({"contents": "read"}, workflow["permissions"])

    def test_signing_upload_and_tag_boundaries_stay_separate(self) -> None:
        jobs = load(DISPATCH)["jobs"]
        self.assertEqual("google-play-qa", jobs["build-signed-phone"]["environment"])
        self.assertEqual("google-play", jobs["publish-internal"]["environment"])
        self.assertEqual({"contents": "read", "id-token": "write"}, jobs["publish-internal"]["permissions"])
        self.assertEqual("android-google-play-mutation", jobs["publish-internal"]["concurrency"]["group"])
        writers = [name for name, job in jobs.items() if (job.get("permissions") or {}).get("contents") == "write"]
        self.assertEqual(["tag-release"], writers)
        self.assertNotIn("environment", jobs["tag-release"])
        self.assertEqual(["resolve", "publish-internal"], jobs["tag-release"]["needs"])
        self.assertEqual("./.github/workflows/android-ci.yml", jobs["qualify"]["uses"])
        self.assertEqual(["resolve", "qualify", "fdroid-release"], jobs["build-signed-phone"]["needs"])
        text = DISPATCH.read_text()
        self.assertNotIn("PLAY_CONSOLE_KEY_JSON", text)
        self.assertNotIn("secrets.", "\n".join(
            json.dumps(jobs[name]) for name in ("publish-internal", "tag-release", "resolve")))
        order = [text.index(marker) for marker in (
            "Build signed phone app bundle", "Remove ephemeral signing credentials after inspection",
            "Retain signed phone bundle with native debug symbols", "Retain immutable phone upload intent receipt",
            "Authenticate to Google Play with protected Workload Identity", "Upload phone bundle to Internal Testing",
            "Retain verified phone upload receipt", "Retain isobot play-release record",
            "Create annotated release tag unless it exists")]
        self.assertEqual(sorted(order), order)

    def test_build_and_artifact_check_use_the_dispatched_version(self) -> None:
        workflow = load(DISPATCH)
        build = step(workflow, "build-signed-phone", "Build signed phone app bundle")["run"]
        self.assertIn('"-Phealthmd.playVersionCode=$PLAY_VERSION_CODE"', build)
        self.assertIn('"-Phealthmd.playVersionName=$PLAY_VERSION_NAME"', build)
        inspect = step(workflow, "build-signed-phone", "Inspect phone bundle ABIs, identity, and deferred-Wear boundary")
        self.assertEqual({"EXPECTED_PHONE_VERSION_CODE", "EXPECTED_PHONE_VERSION_NAME"}, set(inspect["env"]))
        upload = step(workflow, "publish-internal", "Upload phone bundle to Internal Testing")["env"]
        self.assertEqual("internal", upload["PHONE_PLAY_TRACK"])
        self.assertEqual("completed", upload["PLAY_RELEASE_STATUS"])
        self.assertEqual("${{ steps.notes.outputs.path }}", upload["PLAY_RELEASE_NOTES"])

    def test_play_release_artifact_shape(self) -> None:
        workflow = load(DISPATCH)
        retain = step(workflow, "publish-internal", "Retain isobot play-release record")["with"]
        self.assertEqual("play-release", retain["name"])
        self.assertTrue(retain["path"].endswith("/play-release.json"))
        script = step(workflow, "publish-internal", "Write isobot play-release record")["run"]
        with tempfile.TemporaryDirectory() as temp:
            receipt = Path(temp) / "phone-upload-receipt.json"
            receipt.write_text(json.dumps({"versionCode": 55, "track": "internal", "editCommitted": True}))
            env = {**os.environ, "RUNNER_TEMP": temp, "VERSION": "3.5.9", "VERSION_CODE": "55",
                   "RELEASE_SHA": "a" * 40}
            result = subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True)
            self.assertEqual(0, result.returncode, result.stderr)
            record = json.loads((Path(temp) / "play-release/play-release.json").read_text())
            self.assertEqual({"packageName": "com.healthmd.android", "versionCode": 55, "versionName": "3.5.9",
                              "track": "internal", "sha": "a" * 40}, record)
            receipt.write_text(json.dumps({"versionCode": 54, "track": "internal", "editCommitted": True}))
            self.assertNotEqual(0, subprocess.run(["bash", "-c", script], env=env, capture_output=True).returncode)


class SharedQualificationParityTest(unittest.TestCase):
    """The dispatch path copies the tag release's gates; keep the copies identical."""

    def test_fdroid_gate_is_identical(self) -> None:
        self.assertEqual(load(TAG_RELEASE)["jobs"]["fdroid-release"], load(DISPATCH)["jobs"]["fdroid-release"])

    def test_signing_job_differs_only_in_version_source(self) -> None:
        tag_steps = load(TAG_RELEASE)["jobs"]["build-signed-phone"]["steps"]
        dispatch_steps = load(DISPATCH)["jobs"]["build-signed-phone"]["steps"]
        version_specific = {
            "Validate tag, phone-only scope, and committed version",
            "Validate dispatched version, source, and phone-only scope",
            "Build signed phone app bundle",
            "Inspect phone bundle ABIs, identity, and deferred-Wear boundary",
            "Signed phone bundle summary",
        }
        tag_names = [s.get("name") for s in tag_steps]
        dispatch_names = [s.get("name") for s in dispatch_steps]
        self.assertEqual([n for n in tag_names if n not in version_specific],
                         [n for n in dispatch_names if n not in version_specific])
        tag_by_name = {s.get("name"): s for s in tag_steps}
        for dispatched in dispatch_steps:
            name = dispatched.get("name")
            if name in version_specific:
                continue
            with self.subTest(step=name):
                self.assertEqual(tag_by_name[name], dispatched)
        build_tag = tag_by_name["Build signed phone app bundle"]["run"]
        build_dispatch = next(s for s in dispatch_steps if s.get("name") == "Build signed phone app bundle")["run"]
        self.assertTrue(build_dispatch.startswith(build_tag.removesuffix(" --stacktrace")))

    def test_upload_verification_matches_tag_release(self) -> None:
        text = DISPATCH.read_text()
        for needle in ("registered_sha1='805f26eafd9ed5c37fc72a65636cffa4d101812f'",
                       'test "$(sha256sum "$aab" | awk \'{print $1}\')" = "$EXPECTED_AAB_SHA256"',
                       "phoneAabSha256:$aab", "wearIncluded:false", "uploadPrepared:true",
                       "healthmd-android-phone-upload-${{ needs.build-signed-phone.outputs.version }}"
                       "-${{ needs.resolve.outputs.release_sha }}-attempt-${{ github.run_attempt }}",
                       "google-github-actions/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093"):
            with self.subTest(needle=needle):
                self.assertIn(needle, text)


class GradleOverrideTest(unittest.TestCase):
    def test_committed_literals_stay_the_first_parser_matches(self) -> None:
        gradle = GRADLE.read_text()
        code = re.search(r"^\s+versionCode = (\d+)$", gradle, re.MULTILINE).group(1)
        name = re.search(r'^\s+versionName = "([^"]+)"$', gradle, re.MULTILINE).group(1)
        # F-Droid UpdateCheckData (apps/android/fdroid/com.healthmd.android.yml).
        self.assertEqual(code, re.search(r"versionCode\D+(\d+)", gradle).group(1))
        self.assertEqual(name, re.search(r'versionName\W+([^"]+)', gradle).group(1))
        # sed ... | head -1 in android-release.yml, android-announce.yml, verify-phone-only-artifact.sh.
        sed_code = [m.group(1) for m in re.finditer(r".*versionCode = ([0-9_]*).*", gradle)]
        sed_name = [m.group(1) for m in re.finditer(r'.*versionName = "([^"]*)".*', gradle)]
        self.assertEqual(code, sed_code[0])
        self.assertEqual(name, sed_name[0])
        self.assertIn('providers.gradleProperty("healthmd.playVersionCode")', gradle)
        self.assertIn('providers.gradleProperty("healthmd.playVersionName")', gradle)


class DispatchStepScriptTest(unittest.TestCase):
    def test_input_validation(self) -> None:
        script = step(load(DISPATCH), "resolve", "Validate inputs, default-branch ref, and phone-only scope")["run"]
        with tempfile.TemporaryDirectory() as temp:
            repo = Repo(Path(temp))
            sha = repo.git("rev-parse", "HEAD")
            ok = {"DEFAULT_BRANCH": "main", "GITHUB_REF": "refs/heads/main", "GITHUB_SHA": sha,
                  "VERSION_CODE": "55", "VERSION_NAME": "3.5.9", "RELEASE_NOTES": ""}
            for change, success in (
                ({}, True),
                ({"RELEASE_NOTES": "é" * 500 + "\n"}, True),
                ({"RELEASE_NOTES": "x" * 501}, False),
                ({"GITHUB_REF": "refs/heads/feature"}, False),
                ({"GITHUB_REF": "refs/tags/android/v3.5.9"}, False),
                ({"VERSION_CODE": "0"}, False),
                ({"VERSION_CODE": "055"}, False),
                ({"VERSION_CODE": "-1"}, False),
                ({"VERSION_CODE": "2100000001"}, False),
                ({"VERSION_CODE": "1000000"}, False),  # repository phone policy cap
                ({"VERSION_CODE": "55; echo pwned"}, False),
                ({"VERSION_NAME": "3.5"}, False),
                ({"VERSION_NAME": "3.5.9-rc1"}, False),
                ({"VERSION_NAME": "03.5.9"}, False),
                ({"GITHUB_SHA": "0" * 40}, False),
            ):
                with self.subTest(change=change):
                    result = repo.run(script, {**ok, **change})
                    self.assertEqual(success, result.returncode == 0, result.stdout + result.stderr)
            outputs = (Path(temp) / "output").read_text()
            self.assertIn(f"release_sha={sha}\n", outputs)
            self.assertIn("tag=android/v3.5.9\n", outputs)
            result = repo.run(script, {**ok, "VERSION_NAME": "3.6.0"})
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertIn("::warning::apps/android/CHANGELOG.android.md has no 3.6.0 entry", result.stdout)

    def test_tag_creation_is_idempotent_never_moves_and_resolves_for_announce(self) -> None:
        script = step(load(DISPATCH), "tag-release", "Create annotated release tag unless it exists")["run"]
        with tempfile.TemporaryDirectory() as temp:
            repo = Repo(Path(temp))
            first = repo.git("rev-parse", "HEAD")
            repo.git("tag", "-a", "android/v3.5.8", "-m", "Android 3.5.8")
            repo.git("push", "origin", "refs/tags/android/v3.5.8")
            # The dispatched commit keeps the committed 3.5.8/54 literals.
            (repo.path / "README").write_text("change\n")
            repo.git("add", ".")
            repo.git("commit", "-m", "next")
            second = repo.git("rev-parse", "HEAD")
            repo.git("push", "origin", "main")
            env = {"RELEASE_TAG": "android/v3.5.9", "RELEASE_SHA": second, "VERSION": "3.5.9", "VERSION_CODE": "55"}
            result = repo.run(script, env)
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertIn(f"created at {second}", (Path(temp) / "summary").read_text())
            remote = subprocess.check_output(["git", "ls-remote", str(repo.origin), "refs/tags/android/v3.5.9^{}"],
                                             text=True)
            self.assertTrue(remote.startswith(second))
            # A rerun finds the tag at the same SHA.
            result = repo.run(script, env)
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertIn(f"already existed at {second}", (Path(temp) / "summary").read_text())
            # An existing tag at another SHA is left alone and reported.
            result = repo.run(script, {**env, "RELEASE_TAG": "android/v3.5.8", "VERSION": "3.5.8"})
            self.assertEqual(0, result.returncode, result.stderr)
            self.assertIn(f"already exists at {first}", result.stdout)
            self.assertTrue(subprocess.check_output(
                ["git", "ls-remote", str(repo.origin), "refs/tags/android/v3.5.8^{}"], text=True).startswith(first))

            repo.git("fetch", "--tags", "origin")
            resolver = str(repo.path / "apps/android/scripts/resolve-phone-release-tag.sh")
            for code, expected in (
                ("54", "tag=android/v3.5.8\nversion=3.5.8\nsource=committed\n"),
                ("55", "tag=android/v3.5.9\nversion=3.5.9\nsource=dispatch\n"),
            ):
                with self.subTest(code=code):
                    result = repo.run(f'"{resolver}" {code}', {})
                    self.assertEqual(0, result.returncode, result.stderr)
                    self.assertEqual(expected, result.stdout)
            for code in ("56", "0", "x"):
                with self.subTest(code=code):
                    self.assertNotEqual(0, repo.run(f'"{resolver}" {code}', {}).returncode)
            # A second tag claiming the same code is ambiguous.
            repo.git("tag", "-a", "android/v3.5.10", "-m",
                     "dup\n\nPlay-Version-Code: 55\nPlay-Version-Name: 3.5.10")
            self.assertNotEqual(0, repo.run(f'"{resolver}" 55', {}).returncode)

    def test_announce_uses_the_resolver(self) -> None:
        announce = (WORKFLOWS / "android-announce.yml").read_text()
        self.assertIn("apps/android/scripts/resolve-phone-release-tag.sh", announce)
        self.assertIn('python3 apps/android/scripts/validate-phone-release-tag.py "$tag" "$version" "$version_code"',
                      announce)


if __name__ == "__main__":
    unittest.main()
