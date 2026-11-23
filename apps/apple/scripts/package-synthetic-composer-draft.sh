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
