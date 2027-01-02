"""Whole catalog boundary plus small negative controls (portable, no Apple SDK)."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('apple_catalog_coverage', ROOT / 'scripts/validate-apple-localizations.py')
assert SPEC and SPEC.loader
coverage = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(coverage)


def fixture(key='Count %lld', value='Anzahl %lld'):
    return {'sourceLanguage': 'en', 'strings': {key: {'localizations': {
        locale: {'stringUnit': {'state': 'translated', 'value': value}} for locale in coverage.LOCALES
    }}}}


class AppleLocalizationCoverageTests(unittest.TestCase):
    def test_entire_production_catalog_has_complete_target_locales_and_tokens(self):
        load = lambda path: coverage.merger.load_json(path.read_text())
        self.assertEqual(coverage.validate_app_catalog(
            load(coverage.CATALOG), load(coverage.EXEMPTIONS), load(coverage.OLDER_LANGUAGE_GAPS)), [])

    def test_every_string_in_the_app_watch_and_widget_sources_has_a_catalog_key(self):
        self.assertEqual(coverage.missing_keys_everywhere(), [])

    def test_shortcut_phrases_are_translated(self):
        source = coverage.SHORTCUTS.read_text()
        catalog = coverage.merger.load_json(coverage.SHORTCUT_PHRASES.read_text())
        self.assertEqual(coverage.validate_shortcut_phrases(source, catalog), [])
        first = next(iter(catalog['strings'].values()))['localizations']
        first['pl']['stringSet']['values'][0] = 'Bez nazwy'
        self.assertEqual(len(coverage.validate_shortcut_phrases(source, catalog)), 1)
        del first['da']
        self.assertEqual(len(coverage.validate_shortcut_phrases(source, catalog)), 2)
        self.assertTrue(coverage.validate_shortcut_phrases(source + 'phrases: ["New \\(.applicationName)"]', catalog))

    def test_source_text_missing_from_the_catalog_fails(self):
        keys = {'Known', 'Daily at %@ is off', 'Fat %@%%'}
        for known in ['Text("Known")', 'Text("Daily at \\(time) is off")', 'String(localized: "Fat \\(value)%")',
                      'Text(verbatim: "Unknown")', 'Text("\\(a) · \\(b)")', 'Text(on ? "Known" : "Known")']:
            self.assertEqual(coverage.missing_source_keys({'A.swift': known}, keys), [], known)
        for unknown in ['Text("Unknown")', 'Button("Unknown") {}', 'Label("Unknown", systemImage: "x")',
                        'String(localized: "Unknown")', 'Text("Weekly at \\(time) is off")',
                        'Text(on ? "Known" : "Unknown")', '.configurationDisplayName("Unknown")']:
            self.assertEqual(len(coverage.missing_source_keys({'A.swift': unknown}, keys)), 1, unknown)

    def test_older_language_gaps_excuse_only_the_older_languages(self):
        data = fixture()
        localizations = data['strings']['Count %lld']['localizations']
        del localizations['de']
        self.assertTrue(coverage.validate_app_catalog(data, {}, []))
        self.assertEqual(coverage.validate_app_catalog(data, {}, ['Count %lld']), [])
        del localizations['pl']
        self.assertTrue(coverage.validate_app_catalog(data, {}, ['Count %lld']))
        self.assertTrue(coverage.validate_app_catalog(fixture(), {}, ['Gone']))
        self.assertTrue(coverage.validate_app_catalog(fixture(), {}, ['Count %lld']))

    def test_info_plist_watch_and_widget_catalogs_are_complete(self):
        for path, locales in coverage.OTHER_CATALOGS.items():
            with self.subTest(path):
                catalog = coverage.merger.load_json((coverage.ROOT / path).read_text())
                self.assertEqual(coverage.validate(catalog, {}, locales), [])

    def test_project_languages_match_the_checked_locales(self):
        self.assertEqual(coverage.project_languages(coverage.PROJECT.read_text()), set(coverage.LOCALES))

    def test_every_locale_needs_its_own_plural_categories(self):
        unit = {'stringUnit': {'state': 'translated', 'value': 'Pliki: %lld'}}
        data = fixture()
        for branches, expected in [(('one', 'few', 'many', 'other'), True), (('one', 'other'), False)]:
            data['strings']['Count %lld']['localizations']['pl'] = {'variations': {'plural': {b: unit for b in branches}}}
            self.assertEqual(coverage.validate(data, {}) == [], expected)

    def test_missing_any_supported_locale_fails(self):
        for locale in coverage.LOCALES:
            data = fixture()
            del data['strings']['Count %lld']['localizations'][locale]
            self.assertTrue(any('missing localization' in e for e in coverage.validate(data, {})))

    def test_empty_unfinished_or_wrong_argument_fails(self):
        for value, state in [('', 'translated'), ('Anzahl %lld', 'new'), ('%d', 'translated'), ('%lld %lld', 'translated')]:
            data = fixture()
            data['strings']['Count %lld']['localizations']['de']['stringUnit'].update(value=value, state=state)
            self.assertTrue(coverage.validate(data, {}))

    def test_positional_reordering_and_symbolic_english_reference_are_supported(self):
        data = fixture('report_count', 'Wert %1$lld: %2$@')
        data['strings']['report_count']['localizations']['en'] = {'stringUnit': {'state': 'translated', 'value': '%lld records: %@'}}
        self.assertEqual(coverage.validate(data, {}), [])
        data['strings']['report_count']['localizations']['de']['stringUnit']['value'] = '%1$@: %2$lld'
        self.assertTrue(coverage.validate(data, {}))

    def test_exemptions_cannot_hide_prose_or_stale_keys(self):
        data = fixture()
        self.assertTrue(coverage.validate(data, {'Count %lld': 'Please ignore this UI'}))
        self.assertTrue(coverage.validate(data, {'Missing': 'Not in catalog'}))
        self.assertTrue(coverage.validate(data, {'': ''}))
        self.assertEqual(coverage.validate({'sourceLanguage': 'en', 'strings': {': %@': {}}}, {': %@': 'Punctuation only'}), [])

    def test_brace_and_app_shortcut_parameters_are_verbatim(self):
        data = fixture('Export ${date} to {folder}', 'Export ${date} nach {folder}')
        self.assertEqual(coverage.validate(data, {}), [])
        data['strings']['Export ${date} to {folder}']['localizations']['de']['stringUnit']['value'] = 'Export {date} nach {Ordner}'
        self.assertTrue(coverage.validate(data, {}))

    def test_all_variation_leaves_are_checked(self):
        data = fixture()
        data['strings']['Count %lld']['localizations']['de'] = {'variations': {'plural': {
            'one': {'stringUnit': {'state': 'translated', 'value': 'Anzahl %lld'}},
            'other': {'stringUnit': {'state': 'new', 'value': 'Anzahl %lld'}}
        }}}
        self.assertTrue(coverage.validate(data, {}))
        data['strings']['Count %lld']['localizations']['de']['variations']['plural']['other']['stringUnit']['state'] = 'translated'
        self.assertEqual(coverage.validate(data, {}), [])


if __name__ == '__main__':
    unittest.main()
