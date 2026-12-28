#!/usr/bin/env bash
# Per-run signing keychain for release jobs, safe on the Mac mini's self-hosted runner.
#
#   release-keychain.sh setup     create + unlock a keychain under $RUNNER_TEMP, make it the default and
#                                 first in the search list, and note which provisioning profiles exist
#   release-keychain.sh cleanup   (run with `if: always()`) delete that keychain, put the previous
#                                 default/search list back, and delete profiles this run downloaded
#
# Why: release-ios.yml / release-macos.yml import the signing .p12 into this keychain, and Xcode's
# automatic signing (-allowProvisioningUpdates with the API key) may create a development certificate
# whose private key goes into the *default* keychain and download profiles into the account's Library.
# On a throwaway hosted VM that is fine; on the mini the runner account (ci-runner) is shared by every
# repo's runner and keeps its files, so keys would stay behind. This keeps them in a keychain that is
# deleted at the end of the job. (Same script as whereday's deploy-asc.yml, whereday #492.)
#
# The default keychain and search list are ci-runner's user-domain settings (the "dynamic" domain,
# which would be per runner session, is not available to the LaunchDaemon runners: checked on the
# mini 2026-12-21). They change only for the length of the job and are put back by `cleanup`; no
# other job on the mini writes to the default keychain.
set -euo pipefail
trap 'echo "::error::release-keychain.sh failed at line $LINENO"' ERR
cmd=${1:?usage: release-keychain.sh setup|cleanup}
: "${RUNNER_TEMP:?RUNNER_TEMP is not set}"
D=user
STATE="$RUNNER_TEMP/release-keychain-state"
KC="$RUNNER_TEMP/release-signing.keychain-db"
PROFILE_DIRS=("$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles" "$HOME/Library/MobileDevice/Provisioning Profiles")

list_profiles() {
  local dir
  for dir in "${PROFILE_DIRS[@]}"; do
    if [ -d "$dir" ]; then
      find "$dir" -maxdepth 1 -type f \( -name '*.mobileprovision' -o -name '*.provisionprofile' \)
    fi
  done | sort
}

keychains_in() {  # keychain paths of the search list in domain $1, one per line
  security list-keychains -d "$1" 2>/dev/null | tr -d '"' | sed 's/^[[:space:]]*//' | sed '/^$/d' || true
}

case "$cmd" in
  setup)
    mkdir -p "$STATE"; chmod 700 "$STATE"
    keychains_in "$D" > "$STATE/list"
    security default-keychain -d "$D" 2>/dev/null | tr -d '"' | sed 's/^[[:space:]]*//' > "$STATE/default" || true
    list_profiles > "$STATE/profiles-before"

    PW=$(openssl rand -hex 24)
    echo "::add-mask::$PW"
    security delete-keychain "$KC" 2>/dev/null || true
    security create-keychain -p "$PW" "$KC"
    security set-keychain-settings -lut 21600 "$KC"
    security unlock-keychain -p "$PW" "$KC"

    # Apple's intermediate CAs (public certificates, from apple.com/certificateauthority, checked
    # against apple-ca/SHA256SUMS). Hosted images have them; the mini's ci-runner account does not,
    # and without them codesign can't build the chain for "Apple Development"/"Apple Distribution"/
    # "Developer ID" identities and fails with errSecInternalComponent (seen 2026-12-21).
    ca_dir="$(cd "$(dirname "$0")" && pwd)/apple-ca"
    if [ -d "$ca_dir" ]; then
      (cd "$ca_dir" && shasum -a 256 -c SHA256SUMS >/dev/null)
      for cer in "$ca_dir"/*.cer; do
        security import "$cer" -k "$KC" -t cert -f x509 >/dev/null 2>&1 || true
      done
      echo "Imported $(ls "$ca_dir"/*.cer | wc -l | tr -d ' ') Apple intermediate CA certificates"
    fi

    # Search list: the temp keychain first, then what the account already searches (login keychain).
    others=()
    while IFS= read -r k; do [ -n "$k" ] && [ "$k" != "$KC" ] && others+=("$k"); done < "$STATE/list"
    security list-keychains -d "$D" -s "$KC" ${others[@]+"${others[@]}"}
    security default-keychain -d "$D" -s "$KC"
    {
      echo "RELEASE_KEYCHAIN=$KC"
      echo "RELEASE_KEYCHAIN_PASSWORD=$PW"
    } >> "${GITHUB_ENV:-/dev/null}"
    echo "Temp signing keychain ready: $KC"
    ;;

  cleanup)
    status=0
    if [ -f "$STATE/list" ]; then
      prev=()
      while IFS= read -r k; do [ -n "$k" ] && [ "$k" != "$KC" ] && [ -e "$k" ] && prev+=("$k"); done < "$STATE/list"
      security list-keychains -d "$D" -s ${prev[@]+"${prev[@]}"} || status=1
      prev_default=$(cat "$STATE/default" 2>/dev/null || true)
      # A run killed before its cleanup leaves the default on its (deleted) temp keychain: fall back
      # to the account's login keychain then.
      if [ -z "$prev_default" ] || [ "$prev_default" = "$KC" ] || [ ! -e "$prev_default" ]; then
        prev_default="$HOME/Library/Keychains/login.keychain-db"
      fi
      if [ -e "$prev_default" ]; then
        security default-keychain -d "$D" -s "$prev_default" || status=1
      fi
    fi
    security delete-keychain "$KC" 2>/dev/null || true
    rm -f "$KC"

    # Profiles Xcode downloaded during this run (team profiles for the per-run development certificate).
    if [ -f "$STATE/profiles-before" ]; then
      while IFS= read -r p; do
        [ -n "$p" ] || continue
        grep -Fxq "$p" "$STATE/profiles-before" || { rm -f "$p"; echo "removed downloaded profile $(basename "$p")"; }
      done < <(list_profiles)
    fi
    rm -rf "$STATE"
    if security list-keychains -d "$D" 2>/dev/null | grep -Fq "$KC"; then
      echo "::error::temp keychain is still in the $D search list"; status=1
    fi
    echo "Temp signing keychain removed"
    exit $status
    ;;

  *) echo "usage: release-keychain.sh setup|cleanup" >&2; exit 2 ;;
esac
