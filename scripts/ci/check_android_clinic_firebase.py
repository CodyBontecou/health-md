#!/usr/bin/env python3
"""A Play build with clinic access on needs its Firebase settings.

Without them the app builds, but "Allow refresh requests" can never work: a clinic's request for
fresh data reaches Android through Firebase Cloud Messaging. Missing names are printed, never values.
"""
import os
import sys

from check_clinic_privacy_notes import ANDROID_GRADLE, android_enabled

NAMES = ("FIREBASE_PROJECT_ID", "FIREBASE_APPLICATION_ID", "FIREBASE_API_KEY", "FIREBASE_SENDER_ID")


def missing(environment):
    return [name for name in NAMES if not environment.get(name, "").strip()]


def main(environment=os.environ, gradle=None):
    absent = missing(environment)
    enabled = android_enabled(ANDROID_GRADLE.read_text(encoding="utf-8") if gradle is None else gradle)
    if enabled and absent:
        print(f"error: clinic access is on, but these settings are missing: {', '.join(absent)}", file=sys.stderr)
        return 1
    print(f"Clinic access {'on' if enabled else 'off'}; Firebase settings {'missing' if absent else 'present'}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
