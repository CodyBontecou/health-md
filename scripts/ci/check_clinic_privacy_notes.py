#!/usr/bin/env python3
"""No store build ships clinic access while the privacy policy says it isn't available yet.

The public policy (apps/website/privacy-policy.html) marks clinic access as not in the store
versions. The release that turns it on has to remove those notes, and re-check the clinic text, first.

- Source (default): the committed Android and Apple build settings that turn clinic access on.
  Android's `e2e` build type is QA only and never released, so it may have it on.
- `--app PATH`: a built .ipa, .xcarchive or .app. Apple's CLINIC_ACCESS_ENABLED can come from the
  xcodebuild command line, so only the built Info.plist shows what a release really contains.

Runs in the portable CI `contracts` group via scripts/ci/test_clinic_privacy_notes.py, and on the
archive in .github/workflows/release-ios.yml. Run `--app` by hand before any manual upload.
"""
import argparse
import plistlib
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "apps/website/privacy-policy.html"
ANDROID_GRADLE = ROOT / "apps/android/app/build.gradle.kts"

# Any sentence that says the feature is not in / not available in the store versions.
NOTE = re.compile(r"(?:not|n['’]t)\s+(?:yet\s+)?(?:available\s+)?in\s+the\s+store\s+versions", re.I)
ANDROID_ON = re.compile(r'"CLINIC_ACCESS_ENABLED"\s*,\s*"true"')
ANDROID_E2E = re.compile(r'^( *)create\("e2e"\) \{\n.*?^\1\}', re.M | re.S)
APPLE_ON = re.compile(r"CLINIC_ACCESS_ENABLED[\"']?\s*[=:]\s*[\"']?(?:yes|true|1)\b", re.I)
APPLE_FILES = ["*.xcconfig", "*.pbxproj", "*.xcscheme", "*.yml", "*.yaml", "*.sh", "*Makefile"]


def policy_notes(html):
    return len(NOTE.findall(html))


def android_enabled(gradle):
    """Clinic access is on outside the e2e build type."""
    return bool(ANDROID_ON.search(ANDROID_E2E.sub("", gradle)))


def apple_sources(root=ROOT):
    listed = subprocess.run(["git", "ls-files", "-z", "--", *APPLE_FILES], cwd=root,
                            check=True, capture_output=True, text=True).stdout
    paths = (root / name for name in listed.split("\0") if name)
    return [str(path.relative_to(root)) for path in paths
            if path.is_file() and APPLE_ON.search(path.read_text(encoding="utf-8", errors="replace"))]


def app_info(path):
    """The main app's Info.plist from an .ipa, .xcarchive or .app."""
    path = Path(path)
    if path.suffix == ".ipa":
        with zipfile.ZipFile(path) as ipa:
            names = [n for n in ipa.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", n)]
            if len(names) != 1:
                raise ValueError(f"{path}: expected one app, found {len(names)}")
            return plistlib.loads(ipa.read(names[0]))
    apps = [path] if path.suffix == ".app" else sorted(path.glob("Products/Applications/*.app"))
    if len(apps) != 1:
        raise ValueError(f"{path}: expected one app, found {len(apps)}")
    return plistlib.loads((apps[0] / "Info.plist").read_bytes())


def app_enabled(info):
    """Same rule as ClinicAccessFeature.isEnabled(infoDictionary:)."""
    if "ClinicAccessEnabled" not in info:
        raise ValueError("the app's Info.plist has no ClinicAccessEnabled; update this check with the app")
    return str(info["ClinicAccessEnabled"]).strip().lower() in {"yes", "true", "1"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--app", type=Path, help="built .ipa, .xcarchive or .app to check")
    parser.add_argument("--policy", type=Path, default=POLICY)
    args = parser.parse_args(argv)

    if args.app:
        enabled = [str(args.app)] if app_enabled(app_info(args.app)) else []
    else:
        enabled = apple_sources()
        if android_enabled(ANDROID_GRADLE.read_text(encoding="utf-8")):
            enabled.append(str(ANDROID_GRADLE.relative_to(ROOT)))
    notes = policy_notes(args.policy.read_text(encoding="utf-8"))

    if enabled and notes:
        print(f"error: clinic access is on in {', '.join(enabled)}, but the privacy policy still says "
              f"{notes} time(s) that it isn't in the store versions. Before this ships: remove those "
              "notes from apps/website/privacy-policy.html, re-check its clinic text and the App Store "
              "and Play privacy answers, update the policy's dates, and deploy the website.",
              file=sys.stderr)
        return 1
    print(f"Clinic access {'on' if enabled else 'off'}; {notes} \"not in the store versions\" policy note(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
