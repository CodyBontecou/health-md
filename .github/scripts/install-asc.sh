#!/usr/bin/env bash
# Put a pinned, checksum-verified asc (App Store Connect CLI) on PATH for this job only.
#
# The binary goes under $RUNNER_TEMP, which the runner empties after every job, so nothing is
# installed system-wide or kept in the Mac mini's ci-runner account (its Homebrew asc is an old
# 5.x that lacks commands these workflows use). Works on GitHub-hosted Linux and macOS and on the
# mini. Bump ASC_VERSION together with the checksums from asc_<version>_checksums.txt of
# https://github.com/rorkai/App-Store-Connect-CLI/releases.
set -euo pipefail
ASC_VERSION=7.21.4
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64)  asset=linux_amd64; sum=4cdf335388377de67fafd2d895445ab149db04a6d67c09483e9ed46dde6140c0 ;;
  Linux/aarch64) asset=linux_arm64; sum=cd04a6ceb7718cdd2a88b739fbb2339e299bf4e32eb799fa92836e68c3191e52 ;;
  Darwin/arm64)  asset=macOS_arm64; sum=52811f63314373eaac0b6a3513bec064589f62c46b5b6d34a0e8dec552a02329 ;;
  Darwin/x86_64) asset=macOS_amd64; sum=784646d19a2771ba887057e78ee90f6570cbe37f6b1661455e0468d4a0314b92 ;;
  *) echo "::error::no asc build for $(uname -s)/$(uname -m)"; exit 1 ;;
esac
: "${RUNNER_TEMP:?RUNNER_TEMP is not set}"
dir="$RUNNER_TEMP/asc-bin"
mkdir -p "$dir"
curl -fsSL --retry 3 -o "$dir/asc.download" \
  "https://github.com/rorkai/App-Store-Connect-CLI/releases/download/$ASC_VERSION/asc_${ASC_VERSION}_${asset}"
if command -v sha256sum >/dev/null 2>&1; then
  got=$(sha256sum "$dir/asc.download" | awk '{print $1}')
else
  got=$(shasum -a 256 "$dir/asc.download" | awk '{print $1}')
fi
if [ "$got" != "$sum" ]; then
  echo "::error::asc $ASC_VERSION ($asset) checksum mismatch: got $got"
  rm -f "$dir/asc.download"
  exit 1
fi
mv "$dir/asc.download" "$dir/asc"
chmod 755 "$dir/asc"
echo "$dir" >> "${GITHUB_PATH:-/dev/null}"
"$dir/asc" --version
