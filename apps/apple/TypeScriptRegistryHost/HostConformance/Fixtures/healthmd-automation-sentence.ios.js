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

const inputs = [["{when}, write {range}’s {metrics} to {where} as {formats}, and {note}.",{"when":"Every morning at 7:30","range":"yesterday","metrics":"5 metrics","where":"Fixture/Vault","formats":"CSV","note":"update a note"},{"when":"7:30"}],["{when}, write {range}[’s {metrics}][ as {formats}] to {where}[ and {note}].",{"when":"On demand","range":"yesterday","where":"Fixture/Vault"},{}],["{when}, send[ {metrics} for] {range}[ as {formats}] to {where}[ and {note}].",{"when":"Every Monday","range":"7 days","metrics":"5 metrics","formats":"JSON","where":"example.invalid"},{}],["{when}[ · {metrics} as {formats}] to {where}.",{"when":"On demand","metrics":"5 metrics","where":"Fixture/Vault"},{}],["{when}、{where}に{range}の{metrics}を{formats}で書き出し、{note}。",{"when":"毎朝7:30","where":"見本","range":"昨日","metrics":"5項目","formats":"JSON","note":"ノートを更新"},{"when":"7:30"}],["إلى {where}، {when}[، بتنسيق {formats}]",{"when":"كل يوم عند ٧:٣٠","where":"مجلد تجريبي","formats":"CSV"},{"when":"٧:٣٠"}],["{unknown} / {note} / {when}",{"when":"On demand"},{}],["{when}[ · {note}]",{"when":"On demand","note":""},{}],["at {when}, after {when}!",{"when":"07:30 or 07:30"},{"when":"07:30"}],["{when}{range}",{"when":"Monday","range":"Friday"},{"when":"Sunday","range":"Friday"}],["to {where}[ · {note}]",{"where":"🧪/{when}[sample]","note":"Example"},{}],["{when}[ · {unknown}]",{"when":"On demand"},{}],["{when}",{"when":"Export café"},{"when":"café"}],["{when}",{"when":"x 🏳️‍🌈"},{"when":"🏳"}],["{when}̸",{"when":"On demand"},{}]];
const hours = [-1,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24];
const {projectAutomationSentence, automationDayPeriod} = modules["operations/internal/automation-sentence.js"];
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
