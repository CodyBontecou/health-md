#!/usr/bin/env bash
set -euo pipefail
python3 -m unittest discover -s scripts/ci -p 'test_*.py'
# English Android strings changed without their translations fail here, not in the next Play release.
python3 scripts/ci/check_android_translations.py
python3 -m unittest discover -s scripts/native -p 'test_*.py'
# F-Droid release gate and upstream recipe consistency; no SDK or fdroidserver required.
python3 -m unittest discover -s apps/android/scripts/tests -p 'test_fdroid_ci_runner.py'
# Dispatch-driven Play release stays identical to the tag release's gates; local Git only.
python3 -m unittest discover -s apps/android/scripts/tests -p 'test_android_play_release_dispatch.py'
# Every Android UI language needs a Play listing entry (reviewed or draft), so a new
# translation fails its own PR instead of the next Play release. Text and templates only;
# the source-only checkout omits screenshots, which the release job validates.
python3 -m unittest discover -s apps/android/scripts/tests -p 'test_prepare_play_metadata.py'
python3 apps/android/scripts/prepare-play-metadata.py --include-drafts --check
# A production promotion never overwrites a live listing edit the repo doesn't have yet.
python3 -m unittest discover -s apps/android/scripts/tests -p 'test_play_listing_guard.py'
# Bounded native-copy boundary; no SDK or simulator is required.
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_metric_selection_localizations.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_frontmatter_localizations.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_daily_note_localizations.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_individual_tracking_localizations.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_apple_localization_*.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_merge_reviewed_localizations.py'
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_info_plist_development_region.py'
# Every Apple app language needs an App Store listing locale (or a recorded reason), and every
# listing locale its app-info, version text and slide copy. Images are absent here; the
# full check, screenshots included, is `make -C apps/apple check-app-store-metadata`.
python3 -m unittest discover -s apps/apple/scripts/tests -p 'test_validate_app_store_metadata.py'
python3 apps/apple/scripts/validate-app-store-metadata.py --skip-screenshots
# All manifests, fixtures and producer/consumer mirrors; source-only checkout omits media links.
python3 packages/contracts/validate.py --product-parity-only
python3 -m unittest discover -s packages/contracts -p 'test_validate_manifest.py'
# myself.md Cloud sharing proposal: reference model, synthetic vectors and isolation properties.
python3 -m unittest discover -s packages/contracts/proposals/cloud-sharing-v1 -p 'test_*.py'
python3 packages/healthmd-core-rust/scripts/import-native-registry.py --check
python3 packages/healthmd-core-rust/scripts/generate-registry-adapters.py --check

# Manual clinic licensing is metadata-only and has no installed dependencies.
node --test apps/licensing/test/*.test.mjs
python3 -m unittest scripts.tests.test_clinic_export_authorization
python3 packages/healthmd-core-rust/scripts/update-package-fixtures.py --check
# Automation run history proposal (Recent runs): reference model against synthetic vectors.
python3 -m unittest discover -s packages/contracts/proposals/automation-runs-v1 -p 'test_*.py'
