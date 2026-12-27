#!/usr/bin/env python3
"""Validate canonical App Store metadata before it is applied by release workflows.

Checks every locale under apps/apple/metadata:
  * app-info: name and subtitle Unicode length (30 each), privacy URL present.
  * version/<v>/<locale>.json: keywords length (100 UTF-8 bytes), comma
    formatting, intra-field duplicate terms, exact duplication against the
    visible name/subtitle tokens (newest folder only: app-info is the current
    listing, older folders were checked against the app-info of their day), promotional text (170) and description /
    whatsNew (4000) lengths, required keys, and locale parity with app-info.
    Entirely whatsNew-only version folders are explicit release-note patches.
    A folder whose en-US file has no whatsNew is a listing folder: it records
    the store listing ahead of a release, which writes the notes later.

When metadata/locales.json exists it is the list of App Store listing locales:
  * app-info holds exactly those locales;
  * a version folder holds every locale whose `since` is not newer than the
    folder, and none whose `since` is newer;
  * every app language in HealthMd.xcodeproj (knownRegions) maps to a listing
    locale or is listed under `unavailable` with the reason;
  * every App Store screenshot copy file lists exactly those locales, and
    fastlane/screenshots/<locale> and fastlane/screenshots-macos/<locale> hold
    every slide the copy files name (plus the Apple Watch slide). CI's source-only
    checkout has no images: pass --skip-screenshots there.

The gate enforces the mechanical App Store Connect field contract only. It does
not judge linguistic quality, trademark clearance, or medical-claim boundaries,
which require native and legal review.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import sys
import unicodedata

APPLE_ROOT = Path(__file__).resolve().parents[1]
METADATA_ROOT = APPLE_ROOT / "metadata"
APP_INFO_DIR = METADATA_ROOT / "app-info"
VERSION_DIR = METADATA_ROOT / "version"
LOCALES_PATH = METADATA_ROOT / "locales.json"
PROJECT_PATH = APPLE_ROOT / "HealthMd.xcodeproj" / "project.pbxproj"
SCREENSHOT_COPY_PATHS = (
    APPLE_ROOT / "scripts" / "app-store-screenshots" / "iphone.json",
    APPLE_ROOT / "scripts" / "app-store-screenshots" / "ipad.json",
    APPLE_ROOT / "scripts" / "app-store-screenshots" / "duo.json",
)
MAC_SCREENSHOT_COPY_PATH = APPLE_ROOT / "screenshots" / "macos" / "copy.json"
IOS_SCREENSHOT_DIR = APPLE_ROOT / "fastlane" / "screenshots"
MAC_SCREENSHOT_DIR = APPLE_ROOT / "fastlane" / "screenshots-macos"
WATCH_SCREENSHOTS = ("appstore-watch-1.png",)

NAME_LIMIT = 30
SUBTITLE_LIMIT = 30
KEYWORDS_LIMIT_BYTES = 100
PROMOTIONAL_TEXT_LIMIT = 170
LONG_TEXT_LIMIT = 4000

LISTING_KEYS = ("description", "keywords", "marketingUrl", "supportUrl")
REQUIRED_VERSION_KEYS = LISTING_KEYS + ("whatsNew",)
NON_LANGUAGE_REGIONS = {"Base"}


def code_points(text: str) -> int:
    return len(text)


def check(condition: bool, errors: list[str], message: str) -> None:
    if not condition:
        errors.append(message)


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in re.findall(r"\d+", version))


def load_manifest(errors: list[str]) -> dict | None:
    """The listing-locale manifest, or None when there is none (older trees, tests)."""
    if not LOCALES_PATH.exists():
        return None
    manifest = json.loads(LOCALES_PATH.read_text())
    locales = manifest.get("locales")
    check(isinstance(locales, dict) and bool(locales), errors, "locales.json: no locales")
    for locale, entry in (locales or {}).items():
        check(bool(entry.get("appLanguage")), errors, f"locales.json/{locale}: appLanguage missing")
        check(bool(version_key(entry.get("since", ""))), errors, f"locales.json/{locale}: since missing")
    for language, reason in manifest.get("unavailable", {}).items():
        check(bool(str(reason).strip()), errors, f"locales.json: unavailable {language} needs a reason")
    return manifest


def visible_tokens(name: str, subtitle: str) -> set[str]:
    """Lowercased word tokens used by the visible fields, for exact-duplicate checks."""
    tokens: set[str] = set()
    for field in (name, subtitle):
        normalized = unicodedata.normalize("NFC", field).lower()
        for token in normalized.replace(",", " ").replace("、", " ").replace("·", " ").split():
            tokens.add(token.strip(".。"))
    return tokens


def validate_app_info(errors: list[str]) -> dict[str, dict]:
    locales: dict[str, dict] = {}
    for path in sorted(APP_INFO_DIR.glob("*.json")):
        locale = path.stem
        data = json.loads(path.read_text())
        locales[locale] = data
        name = data.get("name", "")
        subtitle = data.get("subtitle", "")
        check(0 < code_points(name) <= NAME_LIMIT, errors,
              f"app-info/{locale}: name is {code_points(name)} chars (limit {NAME_LIMIT})")
        check(0 < code_points(subtitle) <= SUBTITLE_LIMIT, errors,
              f"app-info/{locale}: subtitle is {code_points(subtitle)} chars (limit {SUBTITLE_LIMIT})")
        check(bool(data.get("privacyPolicyUrl")), errors,
              f"app-info/{locale}: privacyPolicyUrl missing")
    return locales


def validate_keywords(locale: str, keywords: str, visible: set[str], errors: list[str]) -> None:
    where = f"{locale}"
    keyword_bytes = len(keywords.encode("utf-8"))
    check(0 < keyword_bytes <= KEYWORDS_LIMIT_BYTES, errors,
          f"{where}: keywords are {keyword_bytes} UTF-8 bytes (limit {KEYWORDS_LIMIT_BYTES})")
    check(", " not in keywords, errors, f"{where}: keywords contain a space after a comma")
    check(" ," not in keywords, errors, f"{where}: keywords contain a space before a comma")
    terms = keywords.split(",")
    seen: set[str] = set()
    for term in terms:
        check(bool(term.strip()), errors, f"{where}: empty keyword term between commas")
        normalized = unicodedata.normalize("NFC", term).lower()
        check(term == unicodedata.normalize("NFC", term), errors,
              f"{where}: keyword term is not NFC-normalized: {term!r}")
        check(normalized not in seen, errors, f"{where}: duplicate keyword term {term!r}")
        seen.add(normalized)
        check(normalized not in visible, errors,
              f"{where}: keyword {term!r} exactly duplicates a visible name/subtitle token")


def expected_version_locales(version: str, app_info: dict[str, dict], manifest: dict | None) -> set[str]:
    if manifest is None:
        return set(app_info)
    return {
        locale for locale, entry in manifest["locales"].items()
        if version_key(entry["since"]) <= version_key(version)
    }


def validate_version(errors: list[str], app_info: dict[str, dict], manifest: dict | None = None) -> bool:
    """Return False when no local version metadata exists (clean checkout)."""
    if not VERSION_DIR.exists() or not any(VERSION_DIR.glob("*/en-US.json")):
        return False
    version_paths = sorted(VERSION_DIR.iterdir())
    newest = max((p.name for p in version_paths if p.is_dir()), key=version_key, default=None)
    for version_path in version_paths:
        if not version_path.is_dir():
            errors.append(f"metadata/version: unexpected file {version_path.name}")
            continue
        version = version_path.name
        locales = sorted(p.stem for p in version_path.glob("*.json"))
        expected = expected_version_locales(version, app_info, manifest)
        missing = sorted(expected - set(locales))
        extra = sorted(set(locales) - expected)
        check(not missing, errors,
              f"version/{version}: missing locales present in app-info: {missing}")
        check(not extra, errors,
              f"version/{version}: locales missing from app-info: {extra}")
        documents = [(path, json.loads(path.read_text())) for path in sorted(version_path.glob("*.json"))]
        notes_only = bool(documents) and all(set(data) == {"whatsNew"} for _, data in documents)
        english = next((data for path, data in documents if path.stem == "en-US"), {})
        listing_only = not notes_only and "whatsNew" not in english
        if notes_only:
            required_keys: tuple[str, ...] = ("whatsNew",)
        elif listing_only:
            required_keys = LISTING_KEYS
        else:
            required_keys = REQUIRED_VERSION_KEYS
        for path, data in documents:
            locale = path.stem
            where = f"version/{version}/{locale}"
            for key in required_keys:
                check(key in data, errors, f"{where}: missing key {key!r}")
            keywords = data.get("keywords", "")
            if keywords:
                visible: set[str] = set()
                if version == newest:
                    info = app_info.get(locale, {})
                    visible = visible_tokens(info.get("name", ""), info.get("subtitle", ""))
                validate_keywords(where, keywords, visible, errors)
            text_keys = [key for key in ("description", "whatsNew") if key in required_keys or key in data]
            for key in text_keys:
                value = data.get(key, "")
                check(bool(value.strip()), errors, f"{where}: empty {key}")
                check(code_points(value) <= LONG_TEXT_LIMIT, errors,
                      f"{where}: {key} is {code_points(value)} chars (limit {LONG_TEXT_LIMIT})")
            promotional = data.get("promotionalText")
            if promotional is not None:
                check(0 < code_points(promotional) <= PROMOTIONAL_TEXT_LIMIT, errors,
                      f"{where}: promotionalText is {code_points(promotional)} chars "
                      f"(limit {PROMOTIONAL_TEXT_LIMIT})")
    return True


def project_languages() -> set[str]:
    text = PROJECT_PATH.read_text()
    match = re.search(r"knownRegions = \((.*?)\);", text, re.S)
    if not match:
        return set()
    regions = {region.strip().strip('"') for region in match.group(1).split(",")}
    return {region for region in regions if region and region not in NON_LANGUAGE_REGIONS}


def validate_manifest(errors: list[str], app_info: dict[str, dict], manifest: dict,
                      check_screenshots: bool = True) -> None:
    listed = set(manifest["locales"])
    check(set(app_info) == listed, errors,
          f"app-info: locales {sorted(set(app_info))} differ from locales.json {sorted(listed)}")

    if PROJECT_PATH.exists():
        mapped = {entry["appLanguage"] for entry in manifest["locales"].values()}
        unavailable = set(manifest.get("unavailable", {}))
        unlisted = sorted(project_languages() - mapped - unavailable)
        check(not unlisted, errors,
              f"locales.json: app languages without an App Store listing locale or an "
              f"`unavailable` reason: {unlisted}")

    for copy_path in SCREENSHOT_COPY_PATHS + (MAC_SCREENSHOT_COPY_PATH,):
        if not copy_path.exists():
            continue
        copy = json.loads(copy_path.read_text())
        where = copy_path.relative_to(APPLE_ROOT)
        supported = set(copy.get("supportedLocales", []))
        check(supported == listed, errors,
              f"{where}: supportedLocales {sorted(supported)} differ from locales.json")
        for slide in copy.get("slides", []):
            missing_copy = sorted(listed - set(slide.get("copy", {})))
            check(not missing_copy, errors, f"{where}: {slide.get('board')} has no copy for {missing_copy}")

    if not check_screenshots:
        return
    ios_outputs = list(WATCH_SCREENSHOTS)
    for copy_path in SCREENSHOT_COPY_PATHS:
        if copy_path.exists():
            # The Duo compositor writes duo-slide-N.png; the published copy is appstore-duo-slide-N.png.
            ios_outputs += [
                name if name.startswith("appstore-") else f"appstore-{name}"
                for name in (slide["output"] for slide in json.loads(copy_path.read_text())["slides"])
            ]
    mac_outputs = []
    if MAC_SCREENSHOT_COPY_PATH.exists():
        mac_outputs = [slide["output"] for slide in json.loads(MAC_SCREENSHOT_COPY_PATH.read_text())["slides"]]
    for locale in sorted(listed):
        for folder, outputs in ((IOS_SCREENSHOT_DIR, ios_outputs), (MAC_SCREENSHOT_DIR, mac_outputs)):
            if not folder.exists() or not outputs:
                continue
            present = {path.name for path in (folder / locale).glob("*.png")}
            absent = [name for name in outputs if name not in present]
            check(not absent, errors,
                  f"{folder.relative_to(APPLE_ROOT)}/{locale}: missing screenshots {absent}")


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    unknown = [arg for arg in args if arg != "--skip-screenshots"]
    if unknown:
        print(f"usage: validate-app-store-metadata.py [--skip-screenshots] (unknown: {unknown})")
        return 2
    errors: list[str] = []
    check(APP_INFO_DIR.is_dir(), errors, "metadata/app-info directory missing")
    has_versions = False
    if not errors:
        manifest = load_manifest(errors)
        app_info = validate_app_info(errors)
        has_versions = validate_version(errors, app_info, manifest)
        if manifest is not None and not errors:
            validate_manifest(errors, app_info, manifest, "--skip-screenshots" not in args)
    if errors:
        print(f"App Store metadata validation FAILED ({len(errors)} error(s)):")
        for error in errors:
            print(f"  - {error}")
        return 1
    scope = "app-info + all local version metadata" if has_versions else "app-info (no local version metadata present)"
    print(f"App Store metadata validation passed: {scope}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
