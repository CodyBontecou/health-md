import unittest

from check_android_clinic_firebase import NAMES, main

ON = 'buildConfigField("boolean", "CLINIC_ACCESS_ENABLED", "true")'
OFF = ON.replace('"true"', '"false"')


class AndroidClinicFirebaseTests(unittest.TestCase):
    def test_clinic_access_needs_every_setting(self):
        complete = {name: "x" for name in NAMES}
        self.assertEqual(main(complete, ON), 0)
        for name in NAMES:
            self.assertEqual(main({**complete, name: " "}, ON), 1, name)

    def test_settings_are_optional_while_clinic_access_is_off(self):
        self.assertEqual(main({}, OFF), 0)


if __name__ == "__main__":
    unittest.main()
