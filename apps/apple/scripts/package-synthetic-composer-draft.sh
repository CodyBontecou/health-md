#!/bin/sh
set -eu

package_comparison() {
    asset="$1"
    enabled="$2"
    destination="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/${asset}"
    if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
       [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
       [ "${enabled}" = "YES" ]; then
        /bin/mkdir -p "$(dirname "${destination}")"
        /usr/bin/install -m 0644 "${SRCROOT}/TypeScriptRegistryHost/HostConformance/Fixtures/${asset}" "${destination}"
    else
        # The same build directory can be reused after turning the opt-in off.
        /bin/rm -f "${destination}"
    fi
}

package_comparison "healthmd-automation-composer-draft.ios.js" "${HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_SHADOW:-NO}"
package_comparison "healthmd-profile-overlap.ios.js" "${HEALTHMD_SYNTHETIC_PROFILE_OVERLAP_SHADOW:-NO}"
package_comparison "healthmd-archive-endpoint-attention.ios.js" "${HEALTHMD_SYNTHETIC_ARCHIVE_ENDPOINT_ATTENTION_SHADOW:-NO}"
package_comparison "healthmd-apple-v11-sleep-range.ios.js" "NO"
package_comparison "healthmd-apple-v11-sleep-range-preview.ios.js" "${HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW:-NO}"
semantics="${HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW:-NO}"
if [ "${HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW:-NO}" = "YES" ] ||
   [ "${HEALTHMD_SYNTHETIC_APPLE_V11_MIXED_PREVIEW:-NO}" = "YES" ]; then
    semantics=YES
fi
package_comparison "healthmd-apple-v11-sleep-semantics.ios.js" "${semantics}"

daily="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-v11-daily-preview.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${daily}")"
    /usr/bin/install -m 0644 "${SRCROOT}/../../packages/healthmd-typescript/build/apple-host-conformance/apple-v11-daily-preview.ios.js" "${daily}"
else
    /bin/rm -f "${daily}"
fi

mixed="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-v11-mixed-preview.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_V11_MIXED_PREVIEW:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${mixed}")"
    /bin/cat "${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-v11-mixed-plan-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-v11-mixed-native-glue.js" > "${mixed}.tmp"
    /bin/mv "${mixed}.tmp" "${mixed}"
else
    /bin/rm -f "${mixed}" "${mixed}.tmp"
fi

destination_text="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-destination-text.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${destination_text}")"
    resources="${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources"
    /bin/cat "${resources}/apple-inline-append-host.js" \
        "${resources}/apple-markdown-update-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-destination-text-native-glue.js" > "${destination_text}.tmp"
    /bin/mv "${destination_text}.tmp" "${destination_text}"
else
    /bin/rm -f "${destination_text}" "${destination_text}.tmp"
fi

file_append="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-file-backed-append.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${file_append}")"
    /bin/cat "${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-file-backed-append-swift-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-file-backed-append-native-glue.js" > "${file_append}.tmp"
    /bin/mv "${file_append}.tmp" "${file_append}"
else
    /bin/rm -f "${file_append}" "${file_append}.tmp"
fi

drive="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-drive-final-bytes.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${drive}")"
    /bin/cat "${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-drive-final-bytes-swift-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-drive-final-bytes-native-glue.js" > "${drive}.tmp"
    /bin/mv "${drive}.tmp" "${drive}"
else
    /bin/rm -f "${drive}" "${drive}.tmp"
fi

scoped_merge="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-scoped-note-merge.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   { [ "${HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON:-NO}" = "YES" ] ||
     [ "${HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON:-NO}" = "YES" ]; }; then
    /bin/mkdir -p "$(dirname "${scoped_merge}")"
    /bin/cat "${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-scoped-note-merge-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-scoped-note-merge-native-glue.js" > "${scoped_merge}.tmp"
    /bin/mv "${scoped_merge}.tmp" "${scoped_merge}"
else
    /bin/rm -f "${scoped_merge}" "${scoped_merge}.tmp"
fi

scoped_patch="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-apple-scoped-note-patch.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${scoped_patch}")"
    /bin/cat "${SRCROOT}/Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-scoped-note-patch-host.js" \
        "${SRCROOT}/TypeScriptRegistryHost/JavaScript/apple-scoped-note-patch-native-glue.js" > "${scoped_patch}.tmp"
    /bin/mv "${scoped_patch}.tmp" "${scoped_patch}"
else
    /bin/rm -f "${scoped_patch}" "${scoped_patch}.tmp"
fi

surface="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/healthmd-automation-sentence-surface.ios.js"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_AUTOMATION_SENTENCE_SURFACE:-NO}" = "YES" ]; then
    runtime="${SRCROOT}/typescript-runtime"
    test -f "${runtime}/node_modules/metro/package.json"
    /bin/mkdir -p "$(dirname "${surface}")"
    npm --prefix "${runtime}" run bundle:sentence-surface -- --platform ios --out "${surface}"
    test -s "${surface}"
else
    /bin/rm -f "${surface}"
fi
