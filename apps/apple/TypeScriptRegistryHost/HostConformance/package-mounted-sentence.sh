#!/bin/sh
set -eu

runtime="$(cd "${PODS_TARGET_SRCROOT:?}/../typescript-runtime" && pwd)"
output="${SCRIPT_OUTPUT_FILE_0:?}"
test -f "$runtime/node_modules/metro/package.json"
mkdir -p "$(dirname "$output")"
npm --prefix "$runtime" run bundle:sentence-fixture -- --platform ios --out "$output"
test -s "$output"
