#!/usr/bin/env python3
"""Fail when Android's English strings and their translations drift apart.

LocalizationContractTest only runs with the release's unit tests, so a PR that changed English text
alone passed CI and then blocked the Google Play release (#921 and #945 held up 3.5.10). This makes the
same comparison on every PR in under a second, without Gradle: languages listed as complete in
TranslationLocales.kt have every string, and every translation, complete or in progress, keeps the
English text's format arguments, {tokens} and line breaks.

Run: python3 scripts/ci/check_android_translations.py
"""
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
ANDROID = ROOT / 'apps/android'
RES_FOLDERS = ('app/src/main/res', 'app/src/play/res', 'wear/src/main/res')
LOCALES = ANDROID / 'app/src/test/java/com/healthmd/localization/TranslationLocales.kt'


def complete_locales(kotlin):
    block = re.search(r'val complete = listOf\((.*?)\n    \)', kotlin, re.DOTALL)
    locales = set(re.findall(r'"([^"]+)"', block.group(1))) if block else set()
    if not locales:
        raise ValueError(f'no complete locales found in {LOCALES}')
    return locales


FORMAT_ARGUMENT = re.compile(r'%(?:\d+\$)?[-#+0,(]*\d*(?:\.\d+)?[a-zA-Z]')
TEMPLATE_TOKEN = re.compile(r'\{\{[#/]?[A-Za-z_]+}}|\{[A-Za-z][A-Za-z0-9_]*}')
TOOLS_IGNORE = '{http://schemas.android.com/tools}ignore'
# values-<language>; not values-night, values-v31, values-sw600dp and the like.
LOCALE_FOLDER = re.compile(r'values-((?:b\+[A-Za-z0-9+]+)|(?:[a-z]{2,3}(?:-r[A-Z]{2})?))$')
NOT_LANGUAGES = {'car'}


def read_folder(folder):
    """{name: (kind, {quantity: text}, translatable)} for the strings and plurals in one values folder."""
    found = {}
    for path in sorted(folder.glob('*.xml')):
        root = ET.parse(path).getroot()
        if root.tag != 'resources':
            continue
        skip_file = 'MissingTranslation' in root.get(TOOLS_IGNORE, '')
        for element in root:
            name = element.get('name')
            if element.tag not in ('string', 'plurals') or not name:
                continue
            if element.tag == 'string':
                values = {None: ''.join(element.itertext())}
            else:
                values = {item.get('quantity'): ''.join(item.itertext()) for item in element.findall('item')}
            translatable = (element.get('translatable') != 'false' and not skip_file
                            and 'MissingTranslation' not in element.get(TOOLS_IGNORE, ''))
            found[name] = (element.tag, values, translatable)
    return found


def markers(text):
    """What a translation must keep: format arguments, {tokens} and line breaks. Order may change."""
    text = text.replace('%%', '')
    arguments = []
    for position, match in enumerate(FORMAT_ARGUMENT.findall(text), 1):
        # "%s" and "%1$s" are the same argument when it is the first one.
        index = re.match(r'%(\d+)\$', match)
        arguments.append(f'%{index.group(1) if index else position}${match[-1].lower()}')
    return sorted(set(arguments)), sorted(TEMPLATE_TOKEN.findall(text)), text.count('\\n')


def check(res, complete=None):
    """Problems in one res folder. `complete` limits which locales must have every string (None = all)."""
    english = read_folder(res / 'values')
    problems = []
    for folder in sorted(res.glob('values-*')):
        match = LOCALE_FOLDER.match(folder.name)
        if not match or match.group(1) in NOT_LANGUAGES:
            continue
        translated = read_folder(folder)
        if not translated:
            continue
        if complete is None or match.group(1) in complete:
            problems += [(name, folder.name, 'is not translated') for name, (_, _, translatable) in english.items()
                         if translatable and name not in translated]
        for name, (kind, values, _) in translated.items():
            if name not in english or english[name][0] != kind:
                continue
            source = english[name][1]
            reference = source.get('other', next(iter(source.values()), ''))
            for quantity, text in values.items():
                want, got = markers(reference), markers(text)
                # A plural form may leave the number out ("one file", "two files").
                if kind == 'plurals' and set(got[0]) <= set(want[0]):
                    got = (want[0], *got[1:])
                if want != got:
                    problems.append((name, folder.name, f'has different placeholders or line breaks: {text[:80]!r}'))
                    break
    return problems


def report(problems):
    """One line per string and problem, with the languages it affects."""
    grouped = {}
    for name, folder, problem in problems:
        grouped.setdefault((name, problem.split(':')[0]), []).append(folder.removeprefix('values-'))
    return [f'"{name}" {problem} in {len(folders)} language(s): {", ".join(folders)}'
            for (name, problem), folders in grouped.items()]


def main():
    lines = []
    complete = complete_locales(LOCALES.read_text(encoding='utf-8'))
    for folder in RES_FOLDERS:
        lines += [f'{folder}: {line}' for line in report(check(ANDROID / folder, complete))]
    if lines:
        print('Android translations are out of date:', file=sys.stderr)
        for line in lines:
            print(f'  {line}', file=sys.stderr)
        print('When you add or change English text, update every values-<language> folder in the same PR '
              '(or mark it translatable="false"). The Google Play release fails otherwise.', file=sys.stderr)
        return 1
    print('Android translations match the English strings.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
