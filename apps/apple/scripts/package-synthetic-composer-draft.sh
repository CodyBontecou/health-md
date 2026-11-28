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
package_comparison "healthmd-apple-v11-sleep-semantics.ios.js" "${HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW:-NO}"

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
