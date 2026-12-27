"""Exercise check_android_translations.py on small string folders and on the shipped ones."""
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_android_translations as check  # noqa: E402


class CheckTranslationsTest(unittest.TestCase):
    def problems(self, english, german, complete=None, folder='values-de'):
        with tempfile.TemporaryDirectory() as directory:
            res = Path(directory)
            for name, body in (('values', english), (folder, german)):
                (res / name).mkdir()
                (res / name / 'strings.xml').write_text(
                    f'<resources xmlns:tools="http://schemas.android.com/tools">{body}</resources>', encoding='utf-8')
            return check.report(check.check(res, complete))

    def test_matching_strings_pass(self):
        self.assertEqual(self.problems('<string name="a">Hi %1$s in {date}</string>',
                                       '<string name="a">{date}: Hallo %s</string>'), [])

    def test_missing_string_fails(self):
        self.assertEqual(self.problems('<string name="a">A</string><string name="b">B</string>',
                                       '<string name="a">A</string>'),
                         ['"b" is not translated in 1 language(s): de'])

    def test_missing_plural_fails(self):
        self.assertTrue(self.problems('<string name="a">A</string><plurals name="b"><item quantity="other">%d</item></plurals>',
                                      '<string name="a">A</string>'))

    def test_untranslatable_and_ignored_strings_pass(self):
        self.assertEqual(self.problems('<string name="a">A</string><string name="b" translatable="false">B</string>'
                                       '<string name="c" tools:ignore="MissingTranslation">C</string>',
                                       '<string name="a">A</string>'), [])

    def test_changed_token_fails(self):
        self.assertTrue(self.problems('<string name="a">{year}, {YR}</string>', '<string name="a">{year}</string>'))

    def test_dropped_format_argument_fails(self):
        self.assertTrue(self.problems('<string name="a">%1$s of %2$d</string>', '<string name="a">%1$s</string>'))

    def test_plain_percent_is_not_an_argument(self):
        self.assertEqual(self.problems('<string name="a">body fat %, 100% free</string>',
                                       '<string name="a">% de graisse, gratuit</string>'), [])

    def test_plural_form_may_leave_the_number_out(self):
        self.assertEqual(self.problems(
            '<plurals name="a"><item quantity="one">%d file</item><item quantity="other">%d files</item></plurals>',
            '<plurals name="a"><item quantity="one">eine Datei</item><item quantity="other">%d Dateien</item></plurals>'), [])

    def test_locale_in_progress_may_miss_strings_but_not_change_tokens(self):
        english = '<string name="a">{a}</string><string name="b">B</string>'
        self.assertEqual(self.problems(english, '<string name="a">{a}</string>', complete={'fr'}), [])
        self.assertTrue(self.problems(english, '<string name="a">x</string>', complete={'fr'}))

    def test_night_folder_is_not_a_language(self):
        self.assertEqual(self.problems('<string name="a">A</string>', '<string name="z">Z</string>', folder='values-night'), [])

    def test_changed_line_breaks_fail(self):
        self.assertTrue(self.problems('<string name="a">A\\nB</string>', '<string name="a">A B</string>'))


class ShippedTranslationsTest(unittest.TestCase):
    def test_complete_locales_are_read_from_the_kotlin_list(self):
        locales = check.complete_locales(check.LOCALES.read_text(encoding='utf-8'))
        self.assertIn('b+pa+Guru', locales)
        self.assertIn('de', locales)



if __name__ == '__main__':
    unittest.main()
