#!/usr/bin/env bash
# Find the single annotated android/v* tag that released a phone versionCode.
#
# Two kinds of release tag exist:
#   - Tag-triggered releases (android-release.yml) build the committed version, so the tagged
#     apps/android/app/build.gradle.kts names the versionCode and versionName.
#   - Dispatch-driven releases (android-play-release.yml) take the version from workflow inputs and
#     record it as Play-Version-Code / Play-Version-Name trailers in the annotated tag message. The
#     tagged Gradle file still holds an older committed version and is ignored for these tags.
#
# Usage: resolve-phone-release-tag.sh <versionCode>   (run inside the repository checkout)
# Prints tag=, version=, source=committed|dispatch lines for $GITHUB_OUTPUT.
set -euo pipefail

code=${1:-}
[[ "$code" =~ ^[1-9][0-9]*$ ]] || { echo "::error::versionCode must be a positive integer" >&2; exit 1; }

trailer() {
  git for-each-ref --format="%(contents:trailers:key=$2,valueonly,separator=%x2C)" "refs/tags/$1" \
    | tr -d '[:space:]'
}

committed_field() {
  local tag=$1 pattern=$2
  git show "$tag:apps/android/app/build.gradle.kts" 2>/dev/null | sed -n "$pattern" | head -1 || true
}

matches=()
while IFS= read -r tag; do
  [[ -n "$tag" ]] || continue
  if [[ "$(git cat-file -t "refs/tags/$tag")" == tag && -n "$(trailer "$tag" Play-Version-Code)" ]]; then
    tag_code=$(trailer "$tag" Play-Version-Code)
    tag_version=$(trailer "$tag" Play-Version-Name)
    source=dispatch
  else
    tag_code=$(committed_field "$tag" 's/.*versionCode = \([0-9][0-9]*\).*/\1/p')
    tag_version=$(committed_field "$tag" 's/.*versionName = "\([^"]*\)".*/\1/p')
    source=committed
  fi
  if [[ "$tag_code" == "$code" ]]; then
    matches+=("$tag $tag_version $source")
  fi
done < <(git tag --list 'android/v*')

if [[ ${#matches[@]} -ne 1 ]]; then
  echo "::error::Expected exactly one android/v* tag for production versionCode $code; found ${#matches[@]}" >&2
  exit 1
fi

read -r tag version source <<<"${matches[0]}"
if [[ "$(git cat-file -t "refs/tags/$tag")" != tag ]]; then
  echo "::error::$tag must be an annotated release tag" >&2
  exit 1
fi
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "::error::$tag does not name a release semantic version" >&2
  exit 1
fi
printf 'tag=%s\nversion=%s\nsource=%s\n' "$tag" "$version" "$source"
