#!/bin/sh
set -eu

asset="healthmd-automation-composer-draft.ios.js"
destination="${TARGET_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/${asset}"
if [ "${CONFIGURATION}" = "Debug-iOS" ] &&
   [ "${EFFECTIVE_PLATFORM_NAME}" = "-iphonesimulator" ] &&
   [ "${HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_SHADOW:-NO}" = "YES" ]; then
    /bin/mkdir -p "$(dirname "${destination}")"
    /usr/bin/install -m 0644 "${SRCROOT}/TypeScriptRegistryHost/HostConformance/Fixtures/${asset}" "${destination}"
else
    # The same build directory can be reused after turning the opt-in off.
    /bin/rm -f "${destination}"
fi
