#!/usr/bin/env python3
"""Protect the F-Droid release gate and the upstream recipe's internal consistency.

F-Droid builds every android/v* tag from source once the app is listed, so a tag
that cannot build the clean F-Droid flavor breaks the F-Droid channel. The Android
release workflow therefore builds and verifies that flavor before any Play upload.
Runs in the portable contracts lane; no SDK, Gradle, or fdroidserver is required.
"""
from __future__ import annotations

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[4]
RELEASE = ROOT / ".github/workflows/android-release.yml"
RECIPE = ROOT / "apps/android/fdroid/com.healthmd.android.yml"


def job(name: str) -> str:
    match = re.search(rf"^  {re.escape(name)}:\n(.*?)(?=^  [\w-]+:\n|\Z)",
                      RELEASE.read_text(), flags=re.MULTILINE | re.DOTALL)
    if not match:
        raise AssertionError(f"Missing workflow job: {name}")
    return match.group(1)


class FdroidReleaseGateTest(unittest.TestCase):
    def test_release_builds_tests_and_verifies_the_unsigned_fdroid_apk(self) -> None:
        build = job("fdroid-release")
        self.assertIn("ref: ${{ needs.resolve.outputs.release_sha }}", build)
        # Lint matches the Play release job, which does not gate on lint.
        for task in (":app:testFdroidDebugUnitTest", ":app:assembleFdroidRelease"):
            self.assertIn(task, build)
        self.assertIn("--no-build-cache", build)
        self.assertIn("SOURCE_DATE_EPOCH", build)
        self.assertIn("./scripts/verify-fdroid-artifact.sh", build)
        self.assertIn("./scripts/validate-fdroid-metadata.sh", build)
        self.assertIn("'fdroidserver==2.4.5'", build)
        self.assertIn("scanner --json --exit-code", build)
        self.assertIn('test "$scanner_status" -eq 0', build)

    def test_fdroid_build_is_clean_and_has_no_release_secrets(self) -> None:
        build = job("fdroid-release")
        self.assertNotIn("secrets.", build)
        self.assertNotIn("environment:", build.split("steps:", 1)[0])
        self.assertIn("test ! -e local.properties", build)
        self.assertIn("cache-targets: none", build)
        self.assertIn("persist-credentials: false", build)

    def test_play_release_requires_the_fdroid_gate(self) -> None:
        header = job("build-signed-phone").split("steps:", 1)[0]
        needs = re.search(r"needs: \[(.*?)\]", header)
        self.assertIsNotNone(needs)
        self.assertIn("fdroid-release", [item.strip() for item in needs.group(1).split(",")])
        self.assertIn("needs.fdroid-release.result == 'success'", header)

    def test_evidence_is_retained_even_when_the_gate_fails(self) -> None:
        build = job("fdroid-release")
        upload = build.split("- name: Retain unsigned F-Droid evidence", 1)[1]
        self.assertIn("if: ${{ always() }}", upload)
        for path in ("app-fdroid-release-unsigned.apk.sha256", "fdroid-release-runtime-classpath.txt",
                     "fdroid-scanner.json", "fdroid-scanner.log"):
            self.assertIn(path, upload)


class FdroidListingTest(unittest.TestCase):
    """fdroiddata accepts only the recipe; the listing must ship in the upstream source."""

    LISTING = ROOT / "apps/android/fastlane/metadata/android"

    def test_upstream_fastlane_listing_is_complete(self) -> None:
        # Portable CI checks out sources without *.png, so images are checked by
        # validate-fdroid-metadata.sh in the release job instead.
        english = self.LISTING / "en-US"
        for name in ("title.txt", "short_description.txt", "full_description.txt"):
            self.assertTrue((english / name).stat().st_size > 0, name)
        self.assertLessEqual(len((english / "short_description.txt").read_text().strip()), 80)
        self.assertFalse((ROOT / "apps/android/fdroid/metadata").exists(),
                         "listing moved to fastlane/metadata/android")

    def test_listing_is_reachable_from_the_recipe_subdir(self) -> None:
        # fdroidserver reads the listing only from the repo root, <subdir>/fastlane or
        # src/<flavor>/fastlane (update.py insert_localized_app_metadata), and fdroiddata
        # review asked for it ("Add fastlane") once subdir became apps/android/app.
        # Play's fastlane keeps apps/android/fastlane, so the subdir gets an in-repo symlink;
        # fdroidserver follows symlinks that stay inside the checkout.
        subdir = re.search(r"^    subdir: (\S+)$", RECIPE.read_text(), flags=re.MULTILINE)
        self.assertIsNotNone(subdir)
        link = ROOT / subdir.group(1) / "fastlane"
        self.assertTrue(link.is_symlink(), f"{link} must link to the listing")
        self.assertEqual(link.resolve(), self.LISTING.parents[1].resolve())
        self.assertTrue((link / "metadata/android/en-US/title.txt").is_file())


class FdroidRecipeTest(unittest.TestCase):
    def test_current_version_matches_the_newest_tagged_build(self) -> None:
        recipe = RECIPE.read_text()
        builds = re.findall(r"- versionName: (\S+)\n\s+versionCode: (\d+)\n\s+commit: (\S+)", recipe)
        self.assertTrue(builds, "recipe declares no builds")
        for _name, _code, commit in builds:
            # fdroiddata requires the full commit hash of the android/v<versionName> tag.
            self.assertRegex(commit, r"^[0-9a-f]{40}$")
        name, code, _commit = builds[-1]
        self.assertIn(f"CurrentVersion: {name}\n", recipe)
        self.assertIn(f"CurrentVersionCode: {code}\n", recipe)
        # Current fdroiddata schema: AutoUpdateMode is "Version"; the tag pattern lives in UpdateCheckMode.
        self.assertIn("AutoUpdateMode: Version\n", recipe)
        self.assertIn("UpdateCheckMode: Tags ^android/v", recipe)
        # The repo-wide source scan must not see Wear (Play services), Apple or website files.
        for path in ("apps/android/wear", "apps/apple", "apps/website"):
            self.assertIn(f"      - {path}\n", recipe)
        # subdir is the app module, where the build directory is generated (fdroiddata review);
        # fdroidserver then finds the flavor APK itself, so the recipe has no output: line.
        self.assertIn("    subdir: apps/android/app\n", recipe)
        self.assertNotIn("output:", recipe)
        # prebuild runs in subdir, so the root settings file is one level up.
        self.assertIn("""prebuild: sed -i -e '/include(":wear")/d' ../settings.gradle.kts""", recipe)
        # Rust build scripts (cargo-ndk install, proc-macro2, serde) need a host C linker.
        # fdroiddata asks for rustup from Debian rather than a rustup srclib.
        self.assertIn("apt-get install -y build-essential rustup\n", recipe)
        self.assertNotIn("srclibs:", recipe)
        self.assertIn("rustup default 1.88.0", recipe)
        # The buildserver release no longer ships OpenJDK 17; take it from bookworm.
        self.assertIn("apt-get install -y -t bookworm openjdk-17-jdk-headless", recipe)
        # fdroidserver runs Gradle with its original PATH; Debian's rustup puts cargo and rustc
        # in /usr/bin, but cargo-ndk is installed by the build step into ~/.cargo/bin.
        # -f: fdroiddata CI builds every version in one container, so the link may already exist.
        self.assertIn("ln -sf /home/vagrant/.cargo/bin/cargo-ndk /usr/local/bin/", recipe)
        self.assertNotIn("ln -s /home/vagrant/", recipe)
        # :app:obsidianNotePreviewAssets reads the note preview from apps/apple, so the newest
        # build removes everything under apps/apple except that directory.
        newest = recipe[recipe.rindex("- versionName: "):]
        self.assertNotIn("      - apps/apple\n", newest)
        self.assertIn("      - apps/apple/HealthMd/iOS/[!R]*\n", newest)
        self.assertIn("      - apps/apple/HealthMd/iOS/Resources/ReleaseNotes\n", newest)
        # The Wear module shares the application ID and declares versionCode 1_000_039, so
        # checkupdates must read the phone app's build file explicitly.
        self.assertIn("UpdateCheckData: apps/android/app/build.gradle.kts|", recipe)


if __name__ == "__main__":
    unittest.main()
