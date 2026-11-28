globalThis.HealthMdAppleInlineAppendHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/apple-inline-append.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planAppleInlineAppend = planAppleInlineAppend;
const separator = '\n\n';
// With the Unicode flag, this matches lone UTF-16 surrogates and skips paired ones.
const unpairedSurrogate = /[\uD800-\uDFFF]/u;
/** Plans Append after the native owner has decoded its inline UTF-8 text. */
function planAppleInlineAppend({ existing, incoming }) {
    if (typeof incoming !== 'string' || unpairedSurrogate.test(incoming)
        || (existing !== null && (typeof existing !== 'string' || unpairedSurrogate.test(existing)))) {
        throw Error('invalid_inline_append_text');
    }
    if (existing === null)
        return { action: 'create', content: incoming };
    const comparableExisting = existing.normalize('NFC');
    const comparableIncoming = incoming.normalize('NFC');
    const comparableBlock = separator + comparableIncoming;
    const start = comparableExisting.length - comparableBlock.length;
    // Swift matches whole graphemes. A preceding CR joins the first LF of the block.
    if (comparableExisting === comparableIncoming
        || (comparableExisting.endsWith(comparableBlock) && comparableExisting[start - 1] !== '\r')) {
        return { action: 'keep', content: existing };
    }
    return { action: 'append', content: existing + separator + incoming };
}

return Object.freeze(exports);
})();

return Object.freeze({plan: modules["operations/internal/apple-inline-append.js"].planAppleInlineAppend});
})();
