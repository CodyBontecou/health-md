"""Clinic access can't ship while the policy says it isn't available (see check_clinic_privacy_notes.py)."""
import io
import plistlib
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_clinic_privacy_notes as check  # noqa: E402

GRADLE = check.ANDROID_GRADLE.read_text(encoding="utf-8")


def run(*argv):
    stderr = io.StringIO()
    with redirect_stdout(io.StringIO()), redirect_stderr(stderr):
        return check.main([str(a) for a in argv]), stderr.getvalue()


class ClinicPrivacyNotesTest(unittest.TestCase):
    def test_committed_source_matches_the_policy(self):
        status, stderr = run()
        self.assertEqual(status, 0, stderr)

    def test_note_wording(self):
        for text in ("this isn’t available in the store versions of the apps yet",
                     "clinic access is not in the store versions yet", "is not yet available in the store versions"):
            self.assertEqual(check.policy_notes(text), 1, text)
        self.assertEqual(check.policy_notes("available in the store versions"), 0)

    def test_android_flag_counts_outside_e2e_only(self):
        off = 'buildConfigField("boolean", "CLINIC_ACCESS_ENABLED", "false")'
        self.assertIn(off, GRADLE)
        self.assertRegex(GRADLE, check.ANDROID_ON)
        self.assertFalse(check.android_enabled(GRADLE))
        self.assertTrue(check.android_enabled(GRADLE.replace(off, off.replace("false", "true"))))

    def test_apple_setting_forms(self):
        for text in ("CLINIC_ACCESS_ENABLED = YES;", "CLINIC_ACCESS_ENABLED=YES", 'CLINIC_ACCESS_ENABLED: "true"'):
            self.assertRegex(text, check.APPLE_ON)
        for text in ("CLINIC_ACCESS_ENABLED = NO", "CLINIC_ACCESS_ENABLED ="):
            self.assertNotRegex(text, check.APPLE_ON)

    def test_built_app(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            noted, clear = tmp / "noted.html", tmp / "clear.html"
            noted.write_text("not in the store versions yet", encoding="utf-8")
            clear.write_text("Clinic access", encoding="utf-8")
            for value, policy, expected in (("YES", noted, 1), ("YES", clear, 0), ("", noted, 0)):
                info = plistlib.dumps({"ClinicAccessEnabled": value})
                app = tmp / "a.xcarchive/Products/Applications/HealthMd.app"
                app.mkdir(parents=True, exist_ok=True)
                (app / "Info.plist").write_bytes(info)
                with zipfile.ZipFile(tmp / "a.ipa", "w") as ipa:
                    ipa.writestr("Payload/HealthMd.app/Info.plist", info)
                    ipa.writestr("Payload/HealthMd.app/PlugIns/W.appex/Info.plist", plistlib.dumps({}))
                for built in (app, tmp / "a.xcarchive", tmp / "a.ipa"):
                    self.assertEqual(run("--app", built, "--policy", policy)[0], expected, (value, built))
            with self.assertRaises(ValueError):
                check.app_enabled({})


if __name__ == "__main__":
    unittest.main()
