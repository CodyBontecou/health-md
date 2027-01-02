#!/usr/bin/env python3
"""Full Apple catalog coverage/token guard; nonlinguistic artifacts are explicit.

This proves catalog resource coverage, not UI reachability or visual correctness.
To add a language: list it in `knownRegions`, `LOCALES` (merge-reviewed-localizations.py),
`PLURAL_BRANCHES` (EXPECTED_PLURAL_BRANCHES in validate-macos-localizations.py) and, if its
widgets are translated, `WIDGET_LOCALES`. This check then reports everything still missing.
"""
from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('reviewed_catalog_merge', ROOT / 'scripts/merge-reviewed-localizations.py')
assert SPEC and SPEC.loader
merger = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(merger)
MAC_SPEC = importlib.util.spec_from_file_location('macos_localizations', ROOT / 'scripts/validate-macos-localizations.py')
assert MAC_SPEC and MAC_SPEC.loader
macos = importlib.util.module_from_spec(MAC_SPEC)
MAC_SPEC.loader.exec_module(macos)
PLURAL_BRANCHES = macos.EXPECTED_PLURAL_BRANCHES
LOCALES = merger.LOCALES
# The iPhone widget extension has its own catalog. Languages older than it still show English there.
WIDGET_LOCALES = ['da', 'fi', 'nb', 'pl', 'sv']
PROJECT = ROOT / 'HealthMd.xcodeproj/project.pbxproj'
CATALOG = ROOT / 'HealthMd/Localizable.xcstrings'
EXEMPTIONS = ROOT / 'scripts/fixtures/apple-localization-literals.json'

# Other catalogs in the iPhone app and the languages each must carry.
OTHER_CATALOGS = {
    'HealthMd/InfoPlist.xcstrings': LOCALES,
    'HealthMdWatch/Localizable.xcstrings': LOCALES,
    'HealthMdWidgets/Localizable.xcstrings': WIDGET_LOCALES,
}


def leaves(node):
    if not isinstance(node, dict):
        return
    if 'stringUnit' in node:
        yield node['stringUnit']
    for key, value in node.items():
        if key != 'stringUnit':
            yield from leaves(value)


def plural_branches(node):
    if not isinstance(node, dict):
        return
    for key, value in node.items():
        if key == 'plural' and isinstance(value, dict):
            yield set(value)
        yield from plural_branches(value)


def project_languages(project):
    regions = re.search(r'knownRegions = \((.*?)\);', project, re.S)
    return {region.strip().strip('"') for region in regions.group(1).split(',')} - {'', 'en', 'Base'} if regions else set()


def validate(catalog, exemptions, locales=LOCALES):
    errors = []
    strings = catalog['strings']
    if catalog.get('sourceLanguage') != 'en':
        errors.append('source language must stay en')
    for key, reason in exemptions.items():
        if key not in strings or not isinstance(reason, str) or not reason.strip():
            errors.append(f'invalid literal exemption: {key!r}')
        # A prose exemption must not become a back door for untranslated UI copy.
        if any(c.isalpha() for c in key.replace('%lld', '').replace('%@', '')) and not key.startswith('https://'):
            errors.append(f'language-bearing exemption: {key!r}')
    for key, entry in strings.items():
        if key in exemptions:
            continue
        english = list(leaves(entry.get('localizations', {}).get('en', {})))
        source = english[0]['value'] if english else key
        for locale in locales:
            localization = entry.get('localizations', {}).get(locale, {})
            units = list(leaves(localization))
            if any(branches != PLURAL_BRANCHES[locale] for branches in plural_branches(localization)):
                errors.append(f'{locale}: plural categories must be {sorted(PLURAL_BRANCHES[locale])}: {key!r}')
            if not units:
                errors.append(f'{locale}: missing localization: {key!r}')
            for unit in units:
                value = unit.get('value')
                if unit.get('state') != 'translated' or not isinstance(value, str) or not value.strip():
                    errors.append(f'{locale}: incomplete translation: {key!r}')
                elif merger.token_signature(source) != merger.token_signature(value):
                    errors.append(f'{locale}: placeholder mismatch: {key!r}')
    return errors


def main():
    errors = validate(merger.load_json(CATALOG.read_text()), merger.load_json(EXEMPTIONS.read_text()))
    for path, locales in OTHER_CATALOGS.items():
        errors += [f'{path}: {error}' for error in validate(merger.load_json((ROOT / path).read_text()), {}, locales)]
    if project_languages(PROJECT.read_text()) != set(LOCALES):
        errors.append('knownRegions and LOCALES list different languages')
    for error in errors:
        print(error)
    if not errors:
        print(f'All language-bearing Apple catalog entries have complete translations in {len(LOCALES)} locales; literal exemptions reviewed.')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
