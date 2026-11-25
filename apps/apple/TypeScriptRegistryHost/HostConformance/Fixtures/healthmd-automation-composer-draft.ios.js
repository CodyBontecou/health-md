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
exports.applyAutomationComposerDraft = applyAutomationComposerDraft;
exports.isAutomationComposerDraftEmpty = isAutomationComposerDraftEmpty;
exports.toggleAutomationComposerField = toggleAutomationComposerField;
exports.toggleAutomationComposerNote = toggleAutomationComposerNote;
/** Apply staged overrides to current native choices without opening or saving a profile. */
function applyAutomationComposerDraft(draft, saved) {
    const fields = new Map();
    for (const [key, { enabled, canEnable }] of saved.fields) {
        const staged = draft.fields.get(key);
        fields.set(key, staged !== undefined && (!staged || canEnable) ? staged : enabled);
    }
    const note = {
        enabled: draft.note ?? saved.note.enabled,
        ...(saved.note.only === undefined ? {} : { only: draft.note === false ? false : saved.note.only }),
    };
    return { fields, note };
}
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
modules["operations/internal/automation-output-choices.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAutomationOutputFormat = isAutomationOutputFormat;
exports.projectAutomationOutputChoices = projectAutomationOutputChoices;
const formatOrder = ['markdown', 'obsidian_bases', 'json', 'csv'];
function isAutomationOutputFormat(value) {
    return formatOrder.some(format => format === value);
}
/** Resolves output choices that use the same rules in both native automation views. */
function projectAutomationOutputChoices(input) {
    const { mode, style, selectedMetrics, availableMetrics, dailyNoteEnabled, labels } = input;
    if (mode !== 'formatted' || (style !== 'summary' && style !== 'composer') ||
        !Number.isSafeInteger(selectedMetrics) || selectedMetrics < 0 ||
        !Number.isSafeInteger(availableMetrics) || availableMetrics < 0)
        return undefined;
    const selected = new Set(input.formats);
    const formats = formatOrder.filter(format => selected.has(format));
    if (formats.length !== selected.size)
        return undefined;
    const composer = style === 'composer';
    const notesOnly = selected.has('markdown') && !selected.has('json') && !selected.has('csv');
    const choices = {};
    if (composer || selectedMetrics < availableMetrics)
        choices.metrics = labels.metrics;
    if (composer || !notesOnly) {
        const names = formats.map(format => labels.formats[format]);
        if (names.some(name => name === undefined))
            return undefined;
        const joined = names.join(' + ');
        // The native composers display different placeholders when format copy is empty.
        if (composer && joined === '')
            return undefined;
        if (joined !== '')
            choices.formats = joined;
    }
    if (dailyNoteEnabled)
        choices.note = labels.noteUpdate;
    else if (composer)
        choices.note = labels.noteLeave;
    return choices;
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-range-presentation.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectAutomationRange = projectAutomationRange;
/** Projects the range label and template choice. The native host supplies localized copy. */
function projectAutomationRange(style, schedule) {
    if (style !== 'composer' && style !== 'summary')
        return undefined;
    if (schedule === null)
        return { kind: 'yesterday', dayCount: 1 };
    if (!Number.isSafeInteger(schedule.lookbackDays) || typeof schedule.todayRefreshEnabled !== 'boolean' ||
        (schedule.platform === 'apple' ? typeof schedule.includeToday !== 'boolean' :
            schedule.platform !== 'android' || typeof schedule.isEnabled !== 'boolean'))
        return undefined;
    // A paused Apple summary retains the Today Refresh range. Android's uses the saved lookback.
    const today = style === 'summary' && schedule.todayRefreshEnabled &&
        (schedule.platform === 'apple' || schedule.isEnabled);
    if (today)
        return { kind: 'today', dayCount: 1 };
    const days = schedule.lookbackDays + (schedule.platform === 'apple' && schedule.includeToday ? 1 : 0);
    if (!Number.isSafeInteger(days))
        return undefined;
    return days > 1 ? { kind: 'rolling', dayCount: days } : { kind: 'yesterday', dayCount: 1 };
}

return Object.freeze(exports);
})();
modules["operations/internal/automation-composer-draft-host.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {
case "./automation-composer-draft.js": return modules["operations/internal/automation-composer-draft.js"];
case "./automation-output-choices.js": return modules["operations/internal/automation-output-choices.js"];
case "./automation-range-presentation.js": return modules["operations/internal/automation-range-presentation.js"];
default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareAutomationComposerDraft = compareAutomationComposerDraft;
const automation_composer_draft_js_1 = require("./automation-composer-draft.js");
const automation_output_choices_js_1 = require("./automation-output-choices.js");
const automation_range_presentation_js_1 = require("./automation-range-presentation.js");
const maximumRequestLength = 32 * 1024;
const maximumStagedFields = 512;
function reject() {
    throw Error('automation_composer_draft_request_rejected');
}
function isMetricKey(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function optionalBoolean(value) {
    return value === null || typeof value === 'boolean';
}
function projectedDraft(rows, note) {
    if (!Array.isArray(rows) || rows.length > maximumStagedFields || !optionalBoolean(note))
        reject();
    const fields = new Map();
    for (const pair of rows) {
        if (!Array.isArray(pair) || pair.length !== 2)
            reject();
        const [key, value] = pair;
        if (!isMetricKey(key) || typeof value !== 'boolean' || fields.has(key))
            reject();
        fields.set(key, value);
    }
    return note === null ? { fields } : { fields, note };
}
function compareApplication(decoded) {
    if (decoded.length !== 5)
        reject();
    const [, stagedFields, stagedNote, savedFields, savedNote] = decoded;
    const draft = projectedDraft(stagedFields, stagedNote);
    if (!Array.isArray(savedFields) || savedFields.length > maximumStagedFields ||
        !Array.isArray(savedNote) || savedNote.length !== 2)
        reject();
    const [enabled, only] = savedNote;
    if (typeof enabled !== 'boolean' || !optionalBoolean(only))
        reject();
    const fields = new Map();
    for (const row of savedFields) {
        if (!Array.isArray(row) || row.length !== 3)
            reject();
        const [key, enabled, canEnable] = row;
        if (!isMetricKey(key) || typeof enabled !== 'boolean' || typeof canEnable !== 'boolean' || fields.has(key))
            reject();
        fields.set(key, { enabled, canEnable });
    }
    const result = (0, automation_composer_draft_js_1.applyAutomationComposerDraft)(draft, { fields, note: only === null ? { enabled } : { enabled, only } });
    return JSON.stringify([[...result.fields].sort(([a], [b]) => a - b), [result.note.enabled, result.note.only ?? null]]);
}
function compareOutput(decoded) {
    if (decoded.length !== 8)
        reject();
    const [, selectedMetrics, availableMetrics, rows, dailyNoteEnabled, metrics, noteUpdate, noteLeave] = decoded;
    if (!isMetricKey(selectedMetrics) || !isMetricKey(availableMetrics) || typeof dailyNoteEnabled !== 'boolean' ||
        typeof metrics !== 'string' || typeof noteUpdate !== 'string' || typeof noteLeave !== 'string' ||
        !Array.isArray(rows) || rows.length > 4)
        reject();
    const formats = [];
    const labels = {};
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2)
            reject();
        const [format, label] = row;
        if (!(0, automation_output_choices_js_1.isAutomationOutputFormat)(format) || typeof label !== 'string' || formats.includes(format))
            reject();
        formats.push(format);
        labels[format] = label;
    }
    const result = (0, automation_output_choices_js_1.projectAutomationOutputChoices)({ mode: 'formatted', style: 'composer', selectedMetrics,
        availableMetrics, formats, dailyNoteEnabled, labels: { metrics, formats: labels, noteUpdate, noteLeave } });
    if (!result)
        reject();
    return JSON.stringify([result.metrics ?? null, result.formats ?? null, result.note ?? null]);
}
function compareRange(decoded) {
    if (decoded.length !== 5)
        reject();
    const [, platform, lookbackDays, todayRefreshEnabled, platformOption] = decoded;
    if ((platform !== 'apple' && platform !== 'android') ||
        typeof todayRefreshEnabled !== 'boolean' || typeof platformOption !== 'boolean')
        reject();
    if (lookbackDays === null && (todayRefreshEnabled || platformOption))
        reject();
    if (lookbackDays !== null && (typeof lookbackDays !== 'number' || !Number.isSafeInteger(lookbackDays)))
        reject();
    const schedule = lookbackDays === null ? null : platform === 'apple'
        ? { platform, lookbackDays, todayRefreshEnabled, includeToday: platformOption }
        : { platform, lookbackDays, todayRefreshEnabled, isEnabled: platformOption };
    const result = (0, automation_range_presentation_js_1.projectAutomationRange)(decoded[0] === 'summary-range' ? 'summary' : 'composer', schedule);
    if (!result)
        reject();
    return JSON.stringify([result.kind, result.dayCount]);
}
/** Compare native editor choices using bounded synthetic inputs and local metric keys. */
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
    if (!Array.isArray(decoded))
        reject();
    if (decoded[0] === 'apply')
        return compareApplication(decoded);
    if (decoded[0] === 'output')
        return compareOutput(decoded);
    if (decoded[0] === 'range' || decoded[0] === 'summary-range')
        return compareRange(decoded);
    if (decoded.length !== 4)
        reject();
    const [stagedFields, stagedNote, metricKey, saved] = decoded;
    if ((metricKey !== null && !isMetricKey(metricKey)) || typeof saved !== 'boolean')
        reject();
    const draft = projectedDraft(stagedFields, stagedNote);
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
