#!/usr/bin/env python3
"""Full Apple catalog coverage/token guard; nonlinguistic artifacts are explicit.

This proves catalog resource coverage, not UI reachability or visual correctness.
To add a language: list it in `knownRegions`, `LOCALES` (merge-reviewed-localizations.py),
`PLURAL_BRANCHES` (EXPECTED_PLURAL_BRANCHES in validate-macos-localizations.py) and `NEW_LOCALES`.
This check then reports everything still missing, including text in the iOS sources that has no key.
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
# Languages added since the gaps below were found must have no gaps. Add each new language here too.
NEW_LOCALES = ['da', 'fi', 'nb', 'pl', 'sv']
# Keys the other languages still show in English. Translate one everywhere, then remove it from the list.
OLDER_LANGUAGE_GAPS = ROOT / 'scripts/fixtures/older-language-gaps.json'
PROJECT = ROOT / 'HealthMd.xcodeproj/project.pbxproj'
CATALOG = ROOT / 'HealthMd/Localizable.xcstrings'
EXEMPTIONS = ROOT / 'scripts/fixtures/apple-localization-literals.json'

# Siri and Shortcuts phrases: one entry per shortcut, keyed by its first phrase.
SHORTCUTS = ROOT / 'HealthMd/iOS/AppIntents/HealthMdAppShortcuts.swift'
SHORTCUT_PHRASES = ROOT / 'HealthMd/iOS/AppIntents/AppShortcuts.xcstrings'

# Other catalogs in the iPhone app and the languages each must carry.
OTHER_CATALOGS = {
    'HealthMd/InfoPlist.xcstrings': LOCALES,
    'HealthMdWatch/Localizable.xcstrings': LOCALES,
    'HealthMdWatchWidgets/Localizable.xcstrings': NEW_LOCALES,  # the older languages show English
    'HealthMdWidgets/Localizable.xcstrings': NEW_LOCALES,  # the older languages show English
}

# The Swift folders whose text each catalog must hold.
SOURCES = {
    'HealthMd/Localizable.xcstrings': ('HealthMd/iOS', 'HealthMd/Shared'),
    'HealthMdWatch/Localizable.xcstrings': ('HealthMdWatch',),
    'HealthMdWatchWidgets/Localizable.xcstrings': ('HealthMdWatchWidgets', 'HealthMdWatchShared'),
    'HealthMdWidgets/Localizable.xcstrings': ('HealthMdWidgets',),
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


# The widget gallery's text, and Text(condition ? "one" : "other"): the shared scanner skips both.
WIDGET_TEXT = re.compile(r'\.(?:configurationDisplayName|description|widgetLabel)\s*\(\s*(")')
TERNARY = re.compile(r'\b(?:Text|Button|Label|Section|Toggle)\s*\([^"\n]*\?\s*(")')


def source_literals(source):
    """(text, line) of each literal that SwiftUI or String(localized:) looks up in the catalog."""
    for raw, kind, line in macos.scan_source_text(source, scan_computed_returns=False):
        if kind != 'AppKit assignment':
            yield raw, line
    for match in WIDGET_TEXT.finditer(source):
        extracted = macos.swift_string_body(source, match.start(1))
        if extracted:
            yield extracted[0], source.count('\n', 0, match.start()) + 1
    for match in TERNARY.finditer(source):
        first = macos.swift_string_body(source, match.start(1))
        if not first:
            continue
        line = source.count('\n', 0, match.start()) + 1
        yield first[0], line
        other = re.compile(r'\s*:\s*(")').match(source, first[1])
        second = macos.swift_string_body(source, other.start(1)) if other else None
        if second:
            yield second[0], line


def catalog_form(raw):
    """Write a Swift literal the way the catalog keys it: escapes resolved, % doubled beside arguments."""
    raw = re.sub(r'\\u\{([0-9A-Fa-f]+)\}', lambda match: chr(int(match.group(1), 16)), raw)
    parts = macos.split_interpolations(raw)
    if all(kind == 'literal' for kind, _ in parts):
        return raw
    return ''.join(text.replace('%', '%%') if kind == 'literal' else f'\\({text})' for kind, text in parts)


def missing_source_keys(sources, keys):
    """Literals in Swift `sources` ({path: text}) with no catalog key: they show in English everywhere."""
    errors = []
    for path, source in sources.items():
        for raw, line in source_literals(source):
            words = ''.join(text for kind, text in macos.split_interpolations(raw) if kind == 'literal')
            if not any(c.isalpha() for c in words) or words.startswith('https://'):
                continue
            if not macos.catalog_key_candidates(catalog_form(raw), keys):
                errors.append(f'{path}:{line}: no catalog key for {raw!r}')
    return errors


def swift_sources(folders):
    return {str(path.relative_to(ROOT)): path.read_text()
            for folder in folders for path in sorted((ROOT / folder).rglob('*.swift'))}


def missing_keys_everywhere():
    errors = []
    for path, folders in SOURCES.items():
        errors += missing_source_keys(swift_sources(folders), merger.load_json((ROOT / path).read_text())['strings'])
    return errors


def validate_shortcut_phrases(source, catalog, locales=NEW_LOCALES):
    """Each shortcut's phrases exist in every locale, as many as in English and each naming the app."""
    errors = []
    shortcuts = [[phrase.replace('\\(.applicationName)', '${applicationName}') for phrase in re.findall(r'"([^"]+)"', block)]
                 for block in re.findall(r'phrases:\s*\[(.*?)\]', source, re.S)]
    if not shortcuts or {phrases[0] for phrases in shortcuts} != set(catalog['strings']):
        errors.append('shortcut phrases and their catalog list different shortcuts')
    for phrases in shortcuts:
        localizations = catalog['strings'].get(phrases[0], {}).get('localizations', {})
        for locale in ['en', *locales]:
            values = localizations.get(locale, {}).get('stringSet', {}).get('values', [])
            if (len(values) != len(phrases) or any(value.count('${applicationName}') != 1 for value in values)
                    or (locale == 'en' and values != phrases)):
                errors.append(f'{locale}: incomplete shortcut phrases: {phrases[0]!r}')
    return errors


def validate_app_catalog(catalog, exemptions, gaps):
    errors = []
    for key in gaps:
        if key not in catalog['strings']:
            errors.append(f'older-language gap is not in the catalog: {key!r}')
        elif all(locale in catalog['strings'][key].get('localizations', {}) for locale in LOCALES):
            errors.append(f'older-language gap is translated everywhere; remove it from the list: {key!r}')
    gapped = {**catalog, 'strings': {key: entry for key, entry in catalog['strings'].items() if key in gaps}}
    complete = {**catalog, 'strings': {key: entry for key, entry in catalog['strings'].items() if key not in gaps}}
    return errors + validate(complete, exemptions) + validate(gapped, {}, NEW_LOCALES)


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
    catalog = merger.load_json(CATALOG.read_text())
    gaps = merger.load_json(OLDER_LANGUAGE_GAPS.read_text())
    errors = validate_app_catalog(catalog, merger.load_json(EXEMPTIONS.read_text()), gaps)
    errors += missing_keys_everywhere()
    errors += validate_shortcut_phrases(SHORTCUTS.read_text(), merger.load_json(SHORTCUT_PHRASES.read_text()))
    for path, locales in OTHER_CATALOGS.items():
        errors += [f'{path}: {error}' for error in validate(merger.load_json((ROOT / path).read_text()), {}, locales)]
    if project_languages(PROJECT.read_text()) != set(LOCALES):
        errors.append('knownRegions and LOCALES list different languages')
    for error in errors:
        print(error)
    if not errors:
        print(f'Every string in the iOS, Watch and widget sources has a catalog key, translated in {len(NEW_LOCALES)} languages '
              f'({", ".join(NEW_LOCALES)}). The other {len(LOCALES) - len(NEW_LOCALES)} lack {len(gaps)} listed keys.')
    return bool(errors)


if __name__ == '__main__':
    raise SystemExit(main())
