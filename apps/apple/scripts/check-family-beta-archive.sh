#!/usr/bin/env bash
# Checks a Health.md iOS family-beta archive before it may go to TestFlight.
#
# Usage: scripts/check-family-beta-archive.sh <path/to/HealthMd-iOS.xcarchive>
#
# Fails unless:
# - the app reports the family-beta version train (4.90.x), never a train the
#   weekly App Store release uses (4.1.x and up on main);
# - the app binary is a Release build that can only talk to production Health.md Cloud:
#   the Debug-only server override (MYSELFMD_SERVER) and the UI-test scenarios
#   are compiled out, the myself.md staging Worker host is absent (Health.md's own
#   production Workers also live on costream.workers.dev, so only that host is
#   checked), and https://cloud.healthmd.app (the Health.md Cloud host) is present.
# Reads only the archive; changes nothing.
set -euo pipefail

ARCHIVE="${1:?usage: $0 <xcarchive>}"
BETA_TRAIN_PREFIX="4.90."
fail() { echo "FAIL: $*" >&2; exit 1; }

APP=$(find "$ARCHIVE/Products/Applications" -maxdepth 1 -name '*.app' | head -1)
[[ -n "$APP" ]] || fail "no .app in $ARCHIVE/Products/Applications"
PLIST="$APP/Info.plist"
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$PLIST")
BUILD=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$PLIST")
BUNDLE=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$PLIST")
EXEC=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$PLIST")
BIN="$APP/$EXEC"

[[ "$BUNDLE" == "com.codybontecou.obsidianhealth" ]] || fail "unexpected bundle id $BUNDLE"
[[ "$VERSION" == "$BETA_TRAIN_PREFIX"* ]] || fail "version $VERSION is not on the family-beta train ${BETA_TRAIN_PREFIX}x"

# Every bundled app extension and the watch app must report the same version and build.
while IFS= read -r -d '' plist; do
  v=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist" 2>/dev/null || true)
  b=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist" 2>/dev/null || true)
  [[ -z "$v" || ( "$v" == "$VERSION" && "$b" == "$BUILD" ) ]] \
    || fail "${plist#"$APP"/} reports $v ($b), app reports $VERSION ($BUILD)"
done < <(find "$APP" -mindepth 2 -name Info.plist \( -path '*.appex/Info.plist' -o -path '*.app/Info.plist' \) -print0)

# Debug builds keep the app's code in <executable>.debug.dylib next to a stub
# executable; scan both so such a build can't slip through.
STRINGS=$(strings -a "$BIN"; [[ ! -f "$BIN.debug.dylib" ]] || strings -a "$BIN.debug.dylib")
for forbidden in MYSELFMD_SERVER UITEST_MYSELFMD_SCENARIO myself-md-staging healthmd-ios-debug; do
  if grep -qF "$forbidden" <<<"$STRINGS"; then
    fail "app binary contains '$forbidden': not a production-only Release build"
  fi
done
grep -qF "https://cloud.healthmd.app" <<<"$STRINGS" || fail "app binary lacks https://cloud.healthmd.app"

echo "OK: $BUNDLE $VERSION ($BUILD), Release, production Health.md Cloud (cloud.healthmd.app) only"
