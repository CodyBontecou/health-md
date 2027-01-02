#!/usr/bin/env bash
# One ABI, one Play build, export planning and native FFI smoke.
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"
: "${ANDROID_SERIAL:?Select exactly one already booted CI device}"
# Other CLI regression tests exercise port 18647. An ephemeral listener keeps
# concurrently running suites from connecting to each other's protocol fixture.
export HEALTHMD_LIVE_DIRECT_PORT=${HEALTHMD_LIVE_DIRECT_PORT:-$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')}
export HEALTHMD_LIVE_PAIRING_CODE=12345678901234567890
abi=${HEALTHMD_CI_ANDROID_ABI:-x86_64}
results=apps/android/build/ci-results
mkdir -p "$results"
# The Android Gradle plugin creates its debug keystore in the Android user home
# (~/.android). Sandboxed check runners may not allow writes there; probe with a
# real file (the permission bits can say writable while a sandbox denies the write)
# and use a build-local home instead. An explicit ANDROID_USER_HOME is respected.
android_user_home_writable() {
    local probe
    mkdir -p "$1" 2>/dev/null || return 1
    probe=$(mktemp "$1/.healthmd-ci-write-probe.XXXXXX" 2>/dev/null) || return 1
    rm -f "$probe"
}
if [[ -z "${ANDROID_USER_HOME:-}" ]] && ! android_user_home_writable "$HOME/.android"; then
    export ANDROID_USER_HOME="$repo_root/apps/android/build/ci-android-user-home"
    mkdir -p "$ANDROID_USER_HOME"
    echo "~/.android is not writable; using ANDROID_USER_HOME=$ANDROID_USER_HOME for the debug keystore" >&2
fi
# Robolectric JVM tests take a download lock in ~ (user.home) and keep their Android
# framework jars in ~/.m2. Where ~ is not writable, give the test JVM a build-local
# user.home for the lock and a shared, writable jar cache under the Gradle home so
# the jars are not downloaded again for each worktree (ci-gradle.init.gradle).
if [[ -z "${HEALTHMD_CI_ROBOLECTRIC_HOME:-}" ]] && ! android_user_home_writable "$HOME"; then
    export HEALTHMD_CI_ROBOLECTRIC_HOME="$repo_root/apps/android/build/ci-robolectric-home"
    if android_user_home_writable "$HOME/.m2/repository"; then
        export HEALTHMD_CI_ROBOLECTRIC_REPO="$HOME/.m2/repository"
    else
        export HEALTHMD_CI_ROBOLECTRIC_REPO="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/healthmd-robolectric-m2"
    fi
    mkdir -p "$HEALTHMD_CI_ROBOLECTRIC_HOME" "$HEALTHMD_CI_ROBOLECTRIC_REPO"
    echo "~ is not writable; Robolectric uses user.home=$HEALTHMD_CI_ROBOLECTRIC_HOME and $HEALTHMD_CI_ROBOLECTRIC_REPO" >&2
fi
rm -rf apps/android/healthmd-core/build/test-results/testDebugUnitTest apps/android/app/build/test-results/testPlayE2eUnitTest apps/android/direct-protocol/build/test-results/test apps/android/healthmd-core/build/outputs/androidTest-results/connected apps/android/app/build/outputs/androidTest-results/connected
# A shared rustc wrapper (sccache) started under another sandbox cannot write this
# checkout's target directories; the guard falls back to plain rustc for this run.
. packages/healthmd-core-rust/scripts/rustc-wrapper-guard.sh
healthmd_guard_rustc_wrapper "${CARGO_TARGET_DIR:-$repo_root/apps/cli/target}"
log="$results/rust-listener.log"
# Launch the test executable directly so the cleanup PID owns the listener,
# rather than killing Cargo and leaving its child holding the TCP port.
cargo test --manifest-path apps/cli/Cargo.toml -p healthmd-client --all-features --locked \
    --test android_live_listener --no-run --message-format=json >"$results/interop-build.json"
listener=$(python3 -c 'import json,sys; a=[json.loads(line) for line in open(sys.argv[1])]; e=[x["executable"] for x in a if x.get("target",{}).get("name")=="android_live_listener" and x.get("executable")]; assert len(e)==1; print(e[0])' "$results/interop-build.json")
"$listener" --ignored --exact accepts_android_pairing_and_v2_negotiation --nocapture >"$log" 2>&1 &
listener_pid=$!
trap 'kill "$listener_pid" 2>/dev/null || true' EXIT
for _ in {1..450}; do
    if rg -q "ANDROID_LIVE_LISTENER_READY:$HEALTHMD_LIVE_DIRECT_PORT" "$log"; then break; fi
    if ! kill -0 "$listener_pid" 2>/dev/null; then cat "$log"; wait "$listener_pid"; exit 1; fi
    sleep 0.1
done
rg -q "ANDROID_LIVE_LISTENER_READY:$HEALTHMD_LIVE_DIRECT_PORT" "$log"
cd apps/android
# Gradle and Kotlin daemons are shared through ~/.gradle and keep the sandbox of
# the job that started them. Reusing one started for another worktree makes this
# worktree's .gradle and build directories unwritable ("Cannot create directory"),
# so each invocation compiles in its own processes.
# --no-daemon can still fork a single-use daemon; registering it in a worktree-local
# registry keeps another job's `gradlew --stop` from stopping it mid-build.
daemon_registry="$repo_root/apps/android/build/ci-gradle-daemon"
mkdir -p "$daemon_registry"
common=(-Phealthmd.ciAbi="$abi" -PhealthmdInstrumentedTestBuildType=e2e --max-workers=2 --console=plain
    --no-daemon -Pkotlin.compiler.execution.strategy=in-process
    -Dorg.gradle.daemon.registry.base="$daemon_registry")
./scripts/run-ci-gradle.sh "${common[@]}" :app:testPlayE2eUnitTest \
    --tests com.healthmd.data.health.HealthConnectPinnedZoneRangeTest \
    --tests com.healthmd.data.health.HealthConnectWorkoutSeriesMemoryTest \
    --tests com.healthmd.widget.glance.ReceiverWorkTest \
    --tests com.healthmd.domain.exportengine.ExportRepositoryEngineSeamTest \
    --tests com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotTest \
    --tests com.healthmd.data.settings.ConfigurationProtectionRepositoryTest \
    --tests com.healthmd.domain.model.ExportHoursTest \
    :direct-protocol:test :healthmd-core:testDebugUnitTest
wait "$listener_pid"
trap - EXIT
# An e2e build left on the device by a QA run can carry another debug key, and Android
# then refuses this one (INSTALL_FAILED_UPDATE_INCOMPATIBLE). Only the e2e app and its
# test package are removed, never the real app; not being installed is fine.
adb=$(command -v adb || true)
for sdk in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$HOME/Library/Android/sdk"; do
    if [[ -z "$adb" && -n "$sdk" && -x "$sdk/platform-tools/adb" ]]; then adb="$sdk/platform-tools/adb"; fi
done
if [[ -n "$adb" ]]; then
    for package in com.healthmd.android.e2e com.healthmd.android.e2e.test; do
        "$adb" -s "$ANDROID_SERIAL" uninstall "$package" >/dev/null 2>&1 || true
    done
else
    echo "adb not found; a leftover e2e app signed with another key would fail the install" >&2
fi
./gradlew "${common[@]}" :app:connectedPlayE2eAndroidTest \
    -Pandroid.testInstrumentationRunnerArguments.class=com.healthmd.domain.semantic.HealthMdSemanticInputAdapterInstrumentationTest,com.healthmd.domain.exportengine.DailyAggregateRustPlannerInstrumentationTest
./gradlew "${common[@]}" :healthmd-core:connectedDebugAndroidTest
cd "$repo_root"
python3 scripts/ci/verify_junit.py \
    apps/android/app/build/test-results/testPlayE2eUnitTest \
    apps/android/direct-protocol/build/test-results/test \
    apps/android/healthmd-core/build/test-results/testDebugUnitTest \
    apps/android/app/build/outputs/androidTest-results/connected \
    apps/android/healthmd-core/build/outputs/androidTest-results/connected \
    --require com.healthmd.domain.semantic.HealthMdSemanticInputAdapterInstrumentationTest#capturedModelEncodesOnceAndProcessesThroughPackagedRustCore \
    --require com.healthmd.domain.exportengine.DailyAggregateRustPlannerInstrumentationTest#packagedCorePlansExactNativeBytesForBothAndroidProfiles \
    --require com.healthmd.data.health.HealthConnectWorkoutSeriesMemoryTest#workoutOnlyExpandsSeriesRecordsOverlappingItsWindow \
    --require com.healthmd.widget.glance.ReceiverWorkTest#workRunsWithoutCrashingWhenGlanceAlreadyClaimedThePendingResult \
    --require com.healthmd.widget.glance.ReceiverWorkTest#workFinishesTheBroadcastWhenItOwnsThePendingResult \
    --require com.healthmd.domain.model.ExportHoursTest#sharedFixtureWindows \
    --require com.healthmd.direct.protocol.LiveCliInteropTest#pairsAndNegotiatesWithRustListener \
    --require com.healthmd.core.HealthMdCoreInstrumentationTest#packagedNativeCorePassesBuildInfoSelfTestAndStableMalformedInputError \
    --require com.healthmd.core.HealthMdCoreInstrumentationTest#packagedProtocolFoundationMatchesPureV1V2CryptoAndTransferFixtures
