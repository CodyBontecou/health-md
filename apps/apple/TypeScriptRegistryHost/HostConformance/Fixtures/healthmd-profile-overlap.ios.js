globalThis.HealthMdExportProfileOverlapHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/export-profile-overlap.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.overlappingExportProfileRows = overlappingExportProfileRows;
/**
 * Finds rows whose exports can overwrite a selected profile's files.
 *
 * The native caller prepares the keys for one snapshot. It resolves destination
 * roots, renders paths for each format and sample date, and interns equal paths
 * using the platform's string equality. It sorts the returned rows for display.
 */
function overlappingExportProfileRows(profileKey, identities) {
    const subject = identities.find(identity => identity.profileKey === profileKey);
    if (!subject || subject.destinationKey === null || subject.formats.length === 0)
        return [];
    const subjectFormats = new Set(subject.formats.map(format => format.formatKey));
    const subjectPaths = new Set(subject.formats.flatMap(format => format.pathKeys));
    const overlaps = [];
    for (const [index, identity] of identities.entries()) {
        if (identity.profileKey === profileKey || identity.destinationKey !== subject.destinationKey)
            continue;
        if (identity.formats.some(({ formatKey, pathKeys }) => subjectFormats.has(formatKey) && pathKeys.some(path => subjectPaths.has(path)))) {
            overlaps.push(index);
        }
    }
    return overlaps;
}

return Object.freeze(exports);
})();
modules["operations/internal/export-profile-overlap-host.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./export-profile-overlap.js": return modules["operations/internal/export-profile-overlap.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareExportProfileOverlap = compareExportProfileOverlap;
const export_profile_overlap_js_1 = require("./export-profile-overlap.js");
const maximumRequestLength = 64 * 1024;
function record(value, keys) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function integerKey(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function validFormat(value) {
    return record(value, ['formatKey', 'pathKeys']) && integerKey(value.formatKey)
        && Array.isArray(value.pathKeys) && value.pathKeys.every(integerKey);
}
function validRow(value) {
    return record(value, ['profileKey', 'destinationKey', 'formats']) && integerKey(value.profileKey)
        && Array.isArray(value.formats)
        && (value.destinationKey === 0 || (value.destinationKey === null && value.formats.length === 0))
        && value.formats.every(validFormat);
}
/** Closed, synthetic host for a single native projection. The subject has key zero. */
function compareExportProfileOverlap(request) {
    if (typeof request !== 'string' || request.length > maximumRequestLength) {
        throw Error('profile_overlap_request_rejected');
    }
    let rows;
    try {
        rows = JSON.parse(request);
    }
    catch {
        throw Error('profile_overlap_request_rejected');
    }
    if (!Array.isArray(rows) || !rows.every(validRow))
        throw Error('profile_overlap_request_rejected');
    return JSON.stringify((0, export_profile_overlap_js_1.overlappingExportProfileRows)(0, rows));
}

return Object.freeze(exports);
})();

return Object.freeze({execute: modules["operations/internal/export-profile-overlap-host.js"].compareExportProfileOverlap});
})();

// Only the synthetic XCTest target includes this adapter.
globalThis.RN$registerCallableModule("ProfileOverlapCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdExportProfileOverlapHost.execute(request);
      } catch {
        // The native conformance host turns a null result into a fixed rejection.
      }
      globalThis.__healthmdProfileOverlapComplete(token, response);
    },
  };
});
