#!/usr/bin/env bash
set -euo pipefail
python3 apps/android/planner-host-conformance/scripts/filter-owner-jar.py --root . \
    --owners apps/android/planner-host-conformance/owner-sources.json --check-sources
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0
# The Ubuntu runner already includes this toolchain. LLD avoids repeated slow
# GNU-linker work across the contract test binaries without reducing coverage.
if [[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] \
    && command -v clang-18 >/dev/null && command -v ld.lld-18 >/dev/null; then
    export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=clang-18
    export RUSTFLAGS="${RUSTFLAGS:-} -C link-arg=-fuse-ld=lld"
fi
cd packages/healthmd-core-rust
cargo test --locked -j 2 -p healthmd-core -p healthmd-protocol -- --quiet
cd ../healthmd-typescript
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node scripts/generate-cli-help.mjs --check
node --test tests/automation-sentence.test.mjs tests/automation-composer-draft.test.mjs tests/automation-android-scheduled-due.test.mjs tests/automation-android-scheduled-cadence.test.mjs tests/automation-android-scheduled-residual.test.mjs tests/automation-apple-scheduled-due.test.mjs tests/automation-apple-scheduled-cadence.test.mjs tests/automation-apple-export-window.test.mjs tests/automation-apple-pending-dates.test.mjs
node --test tests/desktop-help.test.mjs tests/desktop-query-parse-error.test.mjs tests/android-v5-rich-semantic-result.test.mjs tests/apple-v11-daily-json-plan.test.mjs tests/apple-v11-mixed-plan.test.mjs tests/apple-file-backed-append.test.mjs tests/apple-scoped-note-patch.test.mjs tests/apple-scoped-note-merge.test.mjs
HEALTHMD_ENCODING_FROZEN_ONLY=1 HEALTHMD_SEMANTIC_FROZEN_ONLY=1 HEALTHMD_RENDERER_FROZEN_ONLY=1 node --test tests/registry.test.mjs tests/encoding.test.mjs tests/render-unicode.test.mjs tests/android-frozen-sdk.test.mjs tests/android-frozen-v4.test.mjs tests/android-frozen-daily-shadow.test.mjs tests/android-frozen-api-format.test.mjs tests/android-frozen-api-shadow.test.mjs tests/android-frozen-api-failure-format.test.mjs tests/android-frozen-api-failure-shadow.test.mjs tests/android-frozen-mixed-api-shadow.test.mjs tests/android-frozen-two-success-api-shadow.test.mjs tests/android-frozen-two-success-api-boundaries.test.mjs tests/android-frozen-append-shadow.test.mjs tests/android-frozen-direct-update-shadow.test.mjs tests/direct-devices.test.mjs tests/device-name-order.test.mjs tests/direct-devices-unordered.test.mjs tests/desktop-direct-devices.test.mjs tests/desktop-unordered-devices.test.mjs tests/daily-shadow-bundle.test.mjs tests/shadow-ports.test.mjs tests/daily-shadow-control.test.mjs tests/scoped-night-note-control.test.mjs tests/android-frozen-weight-entry-host.test.mjs tests/agent-data-ingest-replay.test.mjs tests/apple-v8-daily-json-shadow.test.mjs tests/android-raw-resume-conformance.test.mjs tests/apple-v8-steps-semantic.test.mjs tests/apple-v8-steps-json-plan.test.mjs tests/legacy-v1-cancel-conformance.test.mjs tests/android-v2-cancel-conformance.test.mjs tests/android-v2-status-conformance.test.mjs
node scripts/package-apple.mjs --check
node --test ../../apps/android/typescript-host/src/test/js/registry-native-glue.test.mjs ../../apps/android/typescript-host/src/test/js/daily-shadow-native-glue.test.mjs
node --test ../../apps/apple/TypeScriptRegistryHost/Tests/registry-native-glue.test.mjs ../../apps/apple/TypeScriptRegistryHost/Tests/apple-v11-daily-native-glue.test.mjs ../../apps/apple/TypeScriptRegistryHost/Tests/apple-v11-mixed-native-glue.test.mjs ../../apps/apple/TypeScriptRegistryHost/Tests/apple-scoped-note-patch-native-glue.test.mjs ../../apps/apple/TypeScriptRegistryHost/Tests/apple-scoped-note-merge-native-glue.test.mjs
