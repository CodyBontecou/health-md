#!/usr/bin/env bash
# Builds the fdroid variant from a copy of the checkout with the F-Droid recipe's `rm:`
# paths deleted and its prebuild applied, as F-Droid's builder does. Catches a build input
# that lives in a removed directory (apps/apple, apps/website, wear).
#
#   apps/android/scripts/check-fdroid-source-tree.sh [gradle task ...]
#
# The default task merges the fdroid release assets, which also builds the Rust core.
set -euo pipefail

android=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$android/../.." && pwd)
recipe="$android/fdroid/com.healthmd.android.yml"
tasks=("$@")
[[ ${#tasks[@]} -gt 0 ]] || tasks=(:app:mergeFdroidReleaseAssets)

work=$(mktemp -d "${TMPDIR:-/tmp}/healthmd-fdroid-tree.XXXXXX")
trap 'rm -rf "$work"' EXIT
git -C "$repo" ls-files -co --exclude-standard -z | (cd "$repo" && tar --null -cf - -T -) | tar -xf - -C "$work"

# The latest build entry's rm: list (the one AutoUpdateMode copies for new versions).
removed=$(awk '
  /^    rm:$/ { list = ""; inrm = 1; next }
  inrm && /^      - / { sub(/^      - /, ""); list = list $0 "\n"; next }
  { inrm = 0 }
  END { printf "%s", list }
' "$recipe")
[[ -n "$removed" ]] || { echo "no rm: paths found in $recipe" >&2; exit 1; }
while IFS= read -r path; do
  [[ -n "$path" && "$path" != /* && "$path" != *..* ]] || { echo "unexpected rm: path '$path'" >&2; exit 1; }
  echo "rm $path"
  rm -rf "${work:?}/$path"
done <<<"$removed"

cd "$work/apps/android"
# The recipe's prebuild drops the wear module it removed.
sed -i.bak -e '/include(":wear")/d' settings.gradle.kts && rm settings.gradle.kts.bak
export ANDROID_USER_HOME="${ANDROID_USER_HOME:-$work/android-user-home}"
./gradlew --init-script scripts/ci-gradle.init.gradle "${tasks[@]}"
echo "fdroid build tasks passed without: $(echo "$removed" | tr '\n' ' ')"
