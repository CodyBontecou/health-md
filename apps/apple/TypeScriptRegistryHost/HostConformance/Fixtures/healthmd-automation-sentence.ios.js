globalThis.HealthMdAutomationSentenceHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/automation-sentence.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.automationDayPeriod = automationDayPeriod;
exports.projectAutomationSentence = projectAutomationSentence;
const automationSentenceTokens = ['when', 'range', 'metrics', 'where', 'formats', 'note'];
// Native emphasis uses grapheme boundaries on Apple and code units on Android.
const splitSensitive = /[\p{M}\p{Cf}\p{Sk}\p{Regional_Indicator}\u0D4E\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF\r\n]/u;
function automationDayPeriod(hour) {
    if (!Number.isSafeInteger(hour))
        return undefined;
    if (hour >= 5 && hour < 12)
        return 'morning';
    if (hour >= 12 && hour < 17)
        return 'afternoon';
    if (hour >= 17 && hour < 21)
        return 'evening';
    return 'night';
}
function isToken(name) {
    return automationSentenceTokens.some((token) => token === name);
}
/** Resolves the shared native grammar, returning undefined for ambiguous templates or emphasis. */
function projectAutomationSentence(template, values, emphasis = {}) {
    const groupPattern = /\[([^\[\]]*)\]/gu;
    const placeholderPattern = /\{([^{}\[\]]*)\}/gu;
    const delimiters = /[\[\]{}]/u;
    if (/[\[\]{}][\p{M}\u200C\u200D]|[\p{Cf}\u0D4E][\[\]{}]/u.test(template))
        return undefined;
    if (delimiters.test(template.replace(/\[[^\[\]]*\]|\{[^{}\[\]]*\}/gu, '')))
        return undefined;
    const segments = [];
    function appendText(text) {
        if (text === '')
            return;
        const last = segments.at(-1);
        if (last?.kind === 'text')
            segments[segments.length - 1] = { kind: 'text', text: last.text + text };
        else
            segments.push({ kind: 'text', text });
    }
    let rejected = false;
    const resolved = template.replace(groupPattern, (_, group) => {
        let complete = true;
        for (const [, name = ''] of group.matchAll(placeholderPattern)) {
            // Native implementations disagree on unknown placeholders in optional groups.
            if (!isToken(name))
                rejected = true;
            else if (values[name] === undefined)
                complete = false;
        }
        if (delimiters.test(group.replace(placeholderPattern, '')))
            rejected = true;
        return complete ? group : '';
    });
    if (rejected)
        return undefined;
    let cursor = 0;
    for (const match of resolved.matchAll(placeholderPattern)) {
        const [placeholder, token = ''] = match;
        appendText(resolved.slice(cursor, match.index));
        cursor = match.index + placeholder.length;
        if (!isToken(token)) {
            appendText(placeholder);
            continue;
        }
        const value = values[token];
        if (value === undefined) {
            appendText(placeholder);
            continue;
        }
        const part = emphasis[token];
        if (!part || part === value) {
            segments.push({ kind: 'choice', token, text: value });
            continue;
        }
        // Keep partial emphasis to text where the two native searches agree.
        if (splitSensitive.test(part) || splitSensitive.test(value) ||
            part !== part.normalize('NFC') || value !== value.normalize('NFC'))
            return undefined;
        const index = value.indexOf(part);
        if (index < 0)
            segments.push({ kind: 'choice', token, text: value });
        else {
            appendText(value.slice(0, index));
            segments.push({ kind: 'choice', token, text: part });
            appendText(value.slice(index + part.length));
        }
    }
    appendText(resolved.slice(cursor));
    return segments;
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
exports.projectAutomationOutputFrame = projectAutomationOutputFrame;
exports.verifyAutomationOutputValues = verifyAutomationOutputValues;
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
function projectAutomationOutputFrame(frame) {
    if (!Array.isArray(frame) || frame.length !== 8)
        return undefined;
    const [operation, selectedMetrics, availableMetrics, rows, dailyNoteEnabled, metrics, noteUpdate, noteLeave] = frame;
    const style = operation === 'summary-output' ? 'summary' : operation === 'output' ? 'composer' : undefined;
    if (!style || typeof selectedMetrics !== 'number' || typeof availableMetrics !== 'number'
        || typeof dailyNoteEnabled !== 'boolean' || typeof metrics !== 'string' || typeof noteUpdate !== 'string'
        || typeof noteLeave !== 'string' || !Array.isArray(rows) || rows.length > formatOrder.length)
        return undefined;
    const formats = [];
    const labels = {};
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 2)
            return undefined;
        const [format, label] = row;
        if (!isAutomationOutputFormat(format) || typeof label !== 'string' || formats.includes(format))
            return undefined;
        formats.push(format);
        labels[format] = label;
    }
    return projectAutomationOutputChoices({ mode: 'formatted', style, selectedMetrics, availableMetrics,
        formats, dailyNoteEnabled, labels: { metrics, formats: labels, noteUpdate, noteLeave } });
}
function verifyAutomationOutputValues(frame, nativeValues, style) {
    if (!Array.isArray(frame) || frame[0] !== (style === 'summary' ? 'summary-output' : 'output'))
        return undefined;
    const projected = projectAutomationOutputFrame(frame);
    if (!projected)
        return undefined;
    const values = { ...nativeValues };
    for (const token of ['metrics', 'formats', 'note']) {
        if (values[token] !== projected[token])
            return undefined;
        delete values[token];
    }
    return { ...values, ...projected };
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

const inputs = [["{when}, write {range}’s {metrics} to {where} as {formats}, and {note}.",{"when":"Every morning at 7:30","range":"yesterday","metrics":"5 metrics","where":"Fixture/Vault","formats":"CSV","note":"update a note"},{"when":"7:30"}],["{when}, write {range}[’s {metrics}][ as {formats}] to {where}[ and {note}].",{"when":"On demand","range":"yesterday","where":"Fixture/Vault"},{}],["{when}, send[ {metrics} for] {range}[ as {formats}] to {where}[ and {note}].",{"when":"Every Monday","range":"7 days","metrics":"5 metrics","formats":"JSON","where":"example.invalid"},{}],["{when}[ · {metrics} as {formats}] to {where}.",{"when":"On demand","metrics":"5 metrics","where":"Fixture/Vault"},{}],["{when}、{where}に{range}の{metrics}を{formats}で書き出し、{note}。",{"when":"毎朝7:30","where":"見本","range":"昨日","metrics":"5項目","formats":"JSON","note":"ノートを更新"},{"when":"7:30"}],["إلى {where}، {when}[، بتنسيق {formats}]",{"when":"كل يوم عند ٧:٣٠","where":"مجلد تجريبي","formats":"CSV"},{"when":"٧:٣٠"}],["{unknown} / {note} / {when}",{"when":"On demand"},{}],["{when}[ · {note}]",{"when":"On demand","note":""},{}],["at {when}, after {when}!",{"when":"07:30 or 07:30"},{"when":"07:30"}],["{when}{range}",{"when":"Monday","range":"Friday"},{"when":"Sunday","range":"Friday"}],["to {where}[ · {note}]",{"where":"🧪/{when}[sample]","note":"Example"},{}],["{when}[ · {unknown}]",{"when":"On demand"},{}],["{when}",{"when":"Export café"},{"when":"café"}],["{when}",{"when":"x 🏳️‍🌈"},{"when":"🏳"}],["{when}̸",{"when":"On demand"},{}]];
const hours = [-1,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24];
const outputInputs = [["summary",0,0,false],["summary",0,0,true],["summary",0,7,false],["summary",0,7,true],["summary",0,8,false],["summary",0,8,true],["summary",1,0,false],["summary",1,0,true],["summary",1,7,false],["summary",1,7,true],["summary",1,8,false],["summary",1,8,true],["summary",2,0,false],["summary",2,0,true],["summary",2,7,false],["summary",2,7,true],["summary",2,8,false],["summary",2,8,true],["summary",3,0,false],["summary",3,0,true],["summary",3,7,false],["summary",3,7,true],["summary",3,8,false],["summary",3,8,true],["summary",4,0,false],["summary",4,0,true],["summary",4,7,false],["summary",4,7,true],["summary",4,8,false],["summary",4,8,true],["summary",5,0,false],["summary",5,0,true],["summary",5,7,false],["summary",5,7,true],["summary",5,8,false],["summary",5,8,true],["summary",6,0,false],["summary",6,0,true],["summary",6,7,false],["summary",6,7,true],["summary",6,8,false],["summary",6,8,true],["summary",7,0,false],["summary",7,0,true],["summary",7,7,false],["summary",7,7,true],["summary",7,8,false],["summary",7,8,true],["summary",8,0,false],["summary",8,0,true],["summary",8,7,false],["summary",8,7,true],["summary",8,8,false],["summary",8,8,true],["summary",9,0,false],["summary",9,0,true],["summary",9,7,false],["summary",9,7,true],["summary",9,8,false],["summary",9,8,true],["summary",10,0,false],["summary",10,0,true],["summary",10,7,false],["summary",10,7,true],["summary",10,8,false],["summary",10,8,true],["summary",11,0,false],["summary",11,0,true],["summary",11,7,false],["summary",11,7,true],["summary",11,8,false],["summary",11,8,true],["summary",12,0,false],["summary",12,0,true],["summary",12,7,false],["summary",12,7,true],["summary",12,8,false],["summary",12,8,true],["summary",13,0,false],["summary",13,0,true],["summary",13,7,false],["summary",13,7,true],["summary",13,8,false],["summary",13,8,true],["summary",14,0,false],["summary",14,0,true],["summary",14,7,false],["summary",14,7,true],["summary",14,8,false],["summary",14,8,true],["summary",15,0,false],["summary",15,0,true],["summary",15,7,false],["summary",15,7,true],["summary",15,8,false],["summary",15,8,true],["composer",0,0,false],["composer",0,0,true],["composer",0,7,false],["composer",0,7,true],["composer",0,8,false],["composer",0,8,true],["composer",1,0,false],["composer",1,0,true],["composer",1,7,false],["composer",1,7,true],["composer",1,8,false],["composer",1,8,true],["composer",2,0,false],["composer",2,0,true],["composer",2,7,false],["composer",2,7,true],["composer",2,8,false],["composer",2,8,true],["composer",3,0,false],["composer",3,0,true],["composer",3,7,false],["composer",3,7,true],["composer",3,8,false],["composer",3,8,true],["composer",4,0,false],["composer",4,0,true],["composer",4,7,false],["composer",4,7,true],["composer",4,8,false],["composer",4,8,true],["composer",5,0,false],["composer",5,0,true],["composer",5,7,false],["composer",5,7,true],["composer",5,8,false],["composer",5,8,true],["composer",6,0,false],["composer",6,0,true],["composer",6,7,false],["composer",6,7,true],["composer",6,8,false],["composer",6,8,true],["composer",7,0,false],["composer",7,0,true],["composer",7,7,false],["composer",7,7,true],["composer",7,8,false],["composer",7,8,true],["composer",8,0,false],["composer",8,0,true],["composer",8,7,false],["composer",8,7,true],["composer",8,8,false],["composer",8,8,true],["composer",9,0,false],["composer",9,0,true],["composer",9,7,false],["composer",9,7,true],["composer",9,8,false],["composer",9,8,true],["composer",10,0,false],["composer",10,0,true],["composer",10,7,false],["composer",10,7,true],["composer",10,8,false],["composer",10,8,true],["composer",11,0,false],["composer",11,0,true],["composer",11,7,false],["composer",11,7,true],["composer",11,8,false],["composer",11,8,true],["composer",12,0,false],["composer",12,0,true],["composer",12,7,false],["composer",12,7,true],["composer",12,8,false],["composer",12,8,true],["composer",13,0,false],["composer",13,0,true],["composer",13,7,false],["composer",13,7,true],["composer",13,8,false],["composer",13,8,true],["composer",14,0,false],["composer",14,0,true],["composer",14,7,false],["composer",14,7,true],["composer",14,8,false],["composer",14,8,true],["composer",15,0,false],["composer",15,0,true],["composer",15,7,false],["composer",15,7,true],["composer",15,8,false],["composer",15,8,true]];
const rangeInputs = [["composer",null,false,false,false],["summary",null,false,false,false],["composer",-2,false,false,false],["composer",-2,false,false,true],["composer",-2,false,true,false],["composer",-2,false,true,true],["composer",-2,true,false,false],["composer",-2,true,false,true],["composer",-2,true,true,false],["composer",-2,true,true,true],["composer",0,false,false,false],["composer",0,false,false,true],["composer",0,false,true,false],["composer",0,false,true,true],["composer",0,true,false,false],["composer",0,true,false,true],["composer",0,true,true,false],["composer",0,true,true,true],["composer",1,false,false,false],["composer",1,false,false,true],["composer",1,false,true,false],["composer",1,false,true,true],["composer",1,true,false,false],["composer",1,true,false,true],["composer",1,true,true,false],["composer",1,true,true,true],["composer",2,false,false,false],["composer",2,false,false,true],["composer",2,false,true,false],["composer",2,false,true,true],["composer",2,true,false,false],["composer",2,true,false,true],["composer",2,true,true,false],["composer",2,true,true,true],["composer",7,false,false,false],["composer",7,false,false,true],["composer",7,false,true,false],["composer",7,false,true,true],["composer",7,true,false,false],["composer",7,true,false,true],["composer",7,true,true,false],["composer",7,true,true,true],["composer",30,false,false,false],["composer",30,false,false,true],["composer",30,false,true,false],["composer",30,false,true,true],["composer",30,true,false,false],["composer",30,true,false,true],["composer",30,true,true,false],["composer",30,true,true,true],["composer",2147483647,false,false,false],["composer",2147483647,false,false,true],["composer",2147483647,false,true,false],["composer",2147483647,false,true,true],["composer",2147483647,true,false,false],["composer",2147483647,true,false,true],["composer",2147483647,true,true,false],["composer",2147483647,true,true,true],["summary",-2,false,false,false],["summary",-2,false,false,true],["summary",-2,false,true,false],["summary",-2,false,true,true],["summary",-2,true,false,false],["summary",-2,true,false,true],["summary",-2,true,true,false],["summary",-2,true,true,true],["summary",0,false,false,false],["summary",0,false,false,true],["summary",0,false,true,false],["summary",0,false,true,true],["summary",0,true,false,false],["summary",0,true,false,true],["summary",0,true,true,false],["summary",0,true,true,true],["summary",1,false,false,false],["summary",1,false,false,true],["summary",1,false,true,false],["summary",1,false,true,true],["summary",1,true,false,false],["summary",1,true,false,true],["summary",1,true,true,false],["summary",1,true,true,true],["summary",2,false,false,false],["summary",2,false,false,true],["summary",2,false,true,false],["summary",2,false,true,true],["summary",2,true,false,false],["summary",2,true,false,true],["summary",2,true,true,false],["summary",2,true,true,true],["summary",7,false,false,false],["summary",7,false,false,true],["summary",7,false,true,false],["summary",7,false,true,true],["summary",7,true,false,false],["summary",7,true,false,true],["summary",7,true,true,false],["summary",7,true,true,true],["summary",30,false,false,false],["summary",30,false,false,true],["summary",30,false,true,false],["summary",30,false,true,true],["summary",30,true,false,false],["summary",30,true,false,true],["summary",30,true,true,false],["summary",30,true,true,true],["summary",2147483647,false,false,false],["summary",2147483647,false,false,true],["summary",2147483647,false,true,false],["summary",2147483647,false,true,true],["summary",2147483647,true,false,false],["summary",2147483647,true,false,true],["summary",2147483647,true,true,false],["summary",2147483647,true,true,true]];
const availableMetrics = 8;
const {projectAutomationSentence, automationDayPeriod} = modules["operations/internal/automation-sentence.js"];
const {projectAutomationOutputChoices} = modules["operations/internal/automation-output-choices.js"];
const {projectAutomationRange} = modules["operations/internal/automation-range-presentation.js"];
const formatIds = ['markdown', 'obsidian_bases', 'json', 'csv'];
function outputChoices(style, mask, selectedMetrics, dailyNoteEnabled, basesName, mode = 'formatted') {
  const choices = projectAutomationOutputChoices({
    mode, style, selectedMetrics, availableMetrics, dailyNoteEnabled,
    formats: formatIds.filter((_, index) => mask & (1 << index)).reverse(),
    labels: {metrics: selectedMetrics + ' metrics', noteUpdate: 'update my daily note',
      noteLeave: 'leave daily notes alone',
      formats: {markdown: 'Markdown', obsidian_bases: basesName, json: 'JSON', csv: 'CSV'}},
  });
  return choices === undefined ? null : [choices.metrics ?? null, choices.formats ?? null, choices.note ?? null];
}
return Object.freeze({
  execute(request) {
    if (typeof request !== "string" || request.length > 64) throw Error("invalid_request");
    const frame = JSON.parse(request);
    if (!Array.isArray(frame) || frame.length !== 2 || !Number.isSafeInteger(frame[1]) || frame[1] < 0) {
      throw Error("invalid_request");
    }
    const [kind, index] = frame;
    if (kind === "sentence" && index < inputs.length) {
      const segments = projectAutomationSentence(...inputs[index]);
      return JSON.stringify(segments?.map(({kind, token, text}) =>
        kind === "text" ? [kind, text] : [kind, token, text]) ?? null);
    }
    if (kind === "period" && index < hours.length) return JSON.stringify(automationDayPeriod(hours[index]));
    if (kind === "output" && index < outputInputs.length) {
      const input = outputInputs[index];
      return JSON.stringify([
        outputChoices(...input, 'Bases'),
        outputChoices(...input, input[0] === 'composer' ? 'Obsidian Bases' : 'Bases'),
      ]);
    }
    if (kind === "output-raw" && index < 2) {
      return JSON.stringify(outputChoices(index === 0 ? 'summary' : 'composer', 15, 7, true, 'Bases', 'raw'));
    }
    if (kind === "range" && index < rangeInputs.length) {
      const [style, lookbackDays, todayRefreshEnabled, isEnabled, includeToday] = rangeInputs[index];
      const apple = {platform: 'apple', lookbackDays, todayRefreshEnabled, includeToday};
      const android = {platform: 'android', lookbackDays, todayRefreshEnabled, isEnabled};
      return JSON.stringify([apple, android].map(input => {
        const result = projectAutomationRange(style, lookbackDays === null ? null : input);
        if (result === undefined) throw Error("invalid_range_fixture");
        return [result.kind, result.dayCount];
      }));
    }
    throw Error("invalid_request");
  },
});
})();

globalThis.RN$registerCallableModule("AutomationSentenceCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdAutomationSentenceHost.execute(request);
      } catch {
        // The fixture host translates a malformed request into a fixed rejection.
      }
      globalThis.__healthmdAutomationSentenceComplete(token, response);
    },
  };
});
