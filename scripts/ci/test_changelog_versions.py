"""The shipped changelogs cover the apps' current versions (see check_changelog_versions.py)."""
import io
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_changelog_versions as check  # noqa: E402


class ShippedChangelogsTest(unittest.TestCase):
    def test_shipped_changelogs_cover_current_versions(self):
        stderr = io.StringIO()
        with redirect_stdout(io.StringIO()), redirect_stderr(stderr):
            status = check.main()
        self.assertEqual(status, 0, stderr.getvalue())

    def test_apple_project_finds_the_app_target(self):
        versions = check.apple_versions(check.APPLE_PROJECT.read_text(encoding="utf-8"))
        self.assertTrue(versions)
        self.assertTrue(all("HealthMd" in targets for targets in versions.values()), versions)


class CheckChangelogTest(unittest.TestCase):
    def test_undated_entry_for_current_version_passes(self):
        text = "## [4.1.0]\n\n### Added\n- New.\n\n## [4.0.2] - 2026-11-30\n### Fixed\n- Old.\n"
        self.assertEqual(check.check_changelog("CHANGELOG.md", text, "4.1.0"), [])
        self.assertEqual(check.check_changelog("CHANGELOG.md", text, "4.0.2"), [])
        self.assertEqual(check.check_changelog("CHANGELOG.md", "## [4.1] - 2026-12-01\n- x\n", "4.1.0"), [])

    def test_missing_entry_says_what_to_add(self):
        problems = check.check_changelog("CHANGELOG.md", "## [4.0.2] - 2026-11-30\n- Old.\n", "4.0.3")
        self.assertEqual(
            problems,
            ["CHANGELOG.md has no `## [4.0.3]` entry; add release notes for 4.0.3 (date optional)."],
        )

    def test_unreleased_section_fails(self):
        problems = check.check_changelog("CHANGELOG.md", "## [Unreleased]\n- Soon.\n## [4.0.2]\n- x\n", "4.0.2")
        self.assertEqual(len(problems), 1)
        self.assertIn("[Unreleased]", problems[0])

    def test_play_only_entry_fails_for_fdroid(self):
        text = "## [3.5.9]\n### Added\n- Restore Purchase.\n  More. <!-- play -->\n"
        self.assertEqual(check.check_changelog("x", text, "3.5.9"), [])
        problems = check.check_changelog("x", text, "3.5.9", require_non_play_entry=True)
        self.assertEqual(len(problems), 1)
        self.assertIn("F-Droid", problems[0])
        text += "### Fixed\n- A crash.\n"
        self.assertEqual(check.check_changelog("x", text, "3.5.9", require_non_play_entry=True), [])

    def test_android_version_name(self):
        gradle = 'defaultConfig {\n        versionName = "3.5.8"\n}\n        versionNameSuffix = "-e2e"\n'
        self.assertEqual(check.android_version(gradle), "3.5.8")


if __name__ == "__main__":
    unittest.main()
