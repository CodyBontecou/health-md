globalThis.HealthMdAutomationComposerDraftHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/automation-composer-draft.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAutomationComposerDraftEmpty = isAutomationComposerDraftEmpty;
exports.toggleAutomationComposerField = toggleAutomationComposerField;
exports.toggleAutomationComposerNote = toggleAutomationComposerNote;
function isAutomationComposerDraftEmpty(draft) {
    return draft.fields.size === 0 && draft.note === undefined;
}
/** Native supplies the current saved selection for this metric. */
function toggleAutomationComposerField(draft, metricId, saved) {
    const next = !(draft.fields.get(metricId) ?? saved);
    const fields = new Map(draft.fields);
    if (next === saved) {
        fields.delete(metricId);
    }
    else {
        fields.set(metricId, next);
    }
    return { ...draft, fields };
}
/** Native supplies the current saved daily-note switch and applies any requested edit. */
function toggleAutomationComposerNote(draft, saved) {
    const next = !(draft.note ?? saved);
    return next === saved ? { fields: draft.fields } : { fields: draft.fields, note: next };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-composer-draft-host.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-composer-draft.js": return modules["operations/internal/automation-composer-draft.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAutomationComposerDraft = compareAutomationComposerDraft;
const automation_composer_draft_js_1 = require("./automation-composer-draft.js");
const maximumRequestLength = 32 * 1024;
const maximumStagedFields = 512;
function reject() {
    throw Error('automation_composer_draft_request_rejected');
}
function isMetricKey(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
/** Closed comparison of one toggle on projected native choices. No settings are accepted. */
function compareAutomationComposerDraft(request) {
    if (typeof request !== 'string' || request.length > maximumRequestLength)
        reject();
    let decoded;
    try {
        decoded = JSON.parse(request);
    }
    catch {
        reject();
    }
    if (!Array.isArray(decoded) || decoded.length !== 4)
        reject();
    const [stagedFields, stagedNote, metricKey, saved] = decoded;
    if (!Array.isArray(stagedFields) || stagedFields.length > maximumStagedFields
        || (stagedNote !== null && typeof stagedNote !== 'boolean')
        || (metricKey !== null && !isMetricKey(metricKey)) || typeof saved !== 'boolean')
        reject();
    const fields = new Map();
    for (const pair of stagedFields) {
        if (!Array.isArray(pair) || pair.length !== 2)
            reject();
        const [key, value] = pair;
        if (!isMetricKey(key) || typeof value !== 'boolean' || fields.has(key))
            reject();
        fields.set(key, value);
    }
    const draft = stagedNote === null ? { fields } : { fields, note: stagedNote };
    const next = metricKey === null
        ? (0, automation_composer_draft_js_1.toggleAutomationComposerNote)(draft, saved)
        : (0, automation_composer_draft_js_1.toggleAutomationComposerField)(draft, metricKey, saved);
    if (next.fields.size > maximumStagedFields)
        reject();
    const orderedFields = [...next.fields].sort(([left], [right]) => left - right);
    return JSON.stringify([orderedFields, next.note ?? null, (0, automation_composer_draft_js_1.isAutomationComposerDraftEmpty)(next)]);
}

return Object.freeze(exports);
})();

return Object.freeze({execute: modules["operations/internal/automation-composer-draft-host.js"].compareAutomationComposerDraft});
})();

globalThis.RN$registerCallableModule("ComposerDraftCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdAutomationComposerDraftHost.execute(request);
      } catch {
        // The test host translates null into a fixed rejection.
      }
      globalThis.__healthmdComposerDraftComplete(token, response);
    },
  };
});
