#!/usr/bin/env python3
"""Each app's bundled changelog has an entry for the app's current version, and no [Unreleased].

Release notes for the next version go straight under `## [X.Y.Z]` (a date is optional). The apps
hide any entry newer than the running version, so pre-written notes stay invisible until a build
reporting X.Y.Z runs. Without an entry for the current version the What's New sheet never shows
after the update and the full history stops at an older release.

Checked:
- iOS: apps/apple/CHANGELOG.md against MARKETING_VERSION of every target that bundles it
  (CFBundleShortVersionString is $(MARKETING_VERSION)).
- Android (Play and F-Droid share versionName): apps/android/CHANGELOG.android.md against
  versionName; the entry must keep at least one bullet without `<!-- play -->`, which F-Droid drops.

Runs in the portable CI `contracts` group via scripts/ci/test_changelog_versions.py, or directly:
`python3 scripts/ci/check_changelog_versions.py`.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APPLE_CHANGELOG = ROOT / "apps/apple/CHANGELOG.md"
APPLE_PROJECT = ROOT / "apps/apple/HealthMd.xcodeproj/project.pbxproj"
ANDROID_CHANGELOG = ROOT / "apps/android/CHANGELOG.android.md"
ANDROID_GRADLE = ROOT / "apps/android/app/build.gradle.kts"
PLAY_ONLY_MARKER = "<!-- play -->"

HEADING = re.compile(r"^## +\[?v?([^\]\s]+)\]?(.*)$")


def version_key(version):
    """Numeric components without trailing zeros, so 3.2 == 3.2.0 (as the apps compare)."""
    parts = [int(n) for n in re.findall(r"\d+", version.split("-")[0].split("+")[0])]
    while parts and parts[-1] == 0:
        parts.pop()
    return tuple(parts)


def releases(markdown):
    """{heading version: [bullet lines]} in file order; includes non-numeric headings like Unreleased."""
    result, current = {}, None
    for line in markdown.splitlines():
        stripped = line.strip()
        if stripped.startswith("## "):
            match = HEADING.match(stripped)
            current = match.group(1) if match else stripped[3:]
            result.setdefault(current, [])
        elif current is not None and stripped.startswith("- "):
            result[current].append(stripped)
        elif current is not None and stripped and line[:1].isspace() and result[current]:
            result[current][-1] += " " + stripped  # wrapped bullet continues
    return result


def check_changelog(name, markdown, version, require_non_play_entry=False):
    """Problems (strings) for one changelog and the app version it must cover."""
    problems = []
    entries = releases(markdown)
    if any(v.lower() == "unreleased" for v in entries):
        problems.append(
            f"{name} has a `## [Unreleased]` section; move its notes under `## [{version}]` "
            "(or the version they ship in). The app hides entries newer than the running version, "
            "so no [Unreleased] section is needed."
        )
    matching = [v for v in entries if v[:1].isdigit() and version_key(v) == version_key(version)]
    if not matching:
        problems.append(
            f"{name} has no `## [{version}]` entry; add release notes for {version} (date optional)."
        )
    elif require_non_play_entry:
        bullets = [b for v in matching for b in entries[v]]
        if bullets and all(PLAY_ONLY_MARKER in b for b in bullets):
            problems.append(
                f"{name}: every `## [{version}]` bullet is marked {PLAY_ONLY_MARKER}, so the F-Droid "
                f"build has no {version} entry; add at least one note for {version} without the marker."
            )
    return problems


def apple_versions(pbxproj):
    """MARKETING_VERSION values of the native targets whose Resources phase bundles CHANGELOG.md."""
    objects = {}
    for match in re.finditer(r"^\t\t([0-9A-F]{24}) /\*[^*]*\*/ = \{\n(.*?)^\t\t\};", pbxproj, re.M | re.S):
        objects[match.group(1)] = match.group(2)
    changelog_phases = {
        oid for oid, body in objects.items()
        if "isa = PBXResourcesBuildPhase" in body and "CHANGELOG.md in Resources" in body
    }
    versions = {}
    for oid, body in objects.items():
        if "isa = PBXNativeTarget" not in body:
            continue
        phases = re.search(r"buildPhases = \((.*?)\);", body, re.S)
        if not phases or not changelog_phases & set(re.findall(r"[0-9A-F]{24}", phases.group(1))):
            continue
        name = re.search(r"\bname = \"?([^\";]+)\"?;", body).group(1)
        config_list = re.search(r"buildConfigurationList = ([0-9A-F]{24})", body).group(1)
        configs = re.search(r"buildConfigurations = \((.*?)\);", objects[config_list], re.S).group(1)
        for config in re.findall(r"[0-9A-F]{24}", configs):
            found = re.search(r"MARKETING_VERSION = \"?([^\";]+)\"?;", objects[config])
            if found:
                versions.setdefault(found.group(1), []).append(name)
    return versions


def android_version(gradle):
    match = re.search(r'^\s*versionName\s*=\s*"([^"]+)"', gradle, re.M)
    return match.group(1) if match else None


def main():
    problems = []
    apple = apple_versions(APPLE_PROJECT.read_text(encoding="utf-8"))
    if not apple:
        problems.append(f"{APPLE_PROJECT.relative_to(ROOT)}: no target bundling CHANGELOG.md has a MARKETING_VERSION.")
    apple_text = APPLE_CHANGELOG.read_text(encoding="utf-8")
    for version in sorted(apple):
        for problem in check_changelog("apps/apple/CHANGELOG.md", apple_text, version):
            if problem not in problems:
                problems.append(problem)

    android = android_version(ANDROID_GRADLE.read_text(encoding="utf-8"))
    if not android:
        problems.append(f"{ANDROID_GRADLE.relative_to(ROOT)}: no versionName found.")
    else:
        problems += check_changelog(
            "apps/android/CHANGELOG.android.md", ANDROID_CHANGELOG.read_text(encoding="utf-8"),
            android, require_non_play_entry=True,
        )

    for problem in problems:
        print(f"error: {problem}", file=sys.stderr)
    if not problems:
        print(f"Changelogs cover iOS {', '.join(sorted(apple))} and Android {android}.")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
