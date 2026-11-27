globalThis.HealthMdArchiveEndpointAttentionHost = (() => {
"use strict";
const modules = Object.create(null);
modules["operations/internal/archive-endpoint-attention-host.js"] = (() => {
const exports = Object.create(null);
function require(name) { switch (name) {

default: throw new Error("host_unavailable");
} }
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.compareArchiveEndpointAttention = compareArchiveEndpointAttention;
const maximumRuns = 256;
const maximumRequestLength = 16 * 1024;
function hasFields(value, fields) {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}
function isRun(value) {
    if (!hasFields(value, ['failed', 'httpStatus']) || typeof value.failed !== 'boolean')
        return false;
    const status = value.httpStatus;
    return status === null || (typeof status === 'number' && Number.isInteger(status) && status >= 0 && status <= 999);
}
function rejected() {
    throw Error('archive_endpoint_attention_request_rejected');
}
/** The native host supplies newest-first failure flags and already parsed status codes. */
function compareArchiveEndpointAttention(request) {
    if (typeof request !== 'string' || request.length > maximumRequestLength)
        return rejected();
    let input;
    try {
        input = JSON.parse(request);
    }
    catch {
        return rejected();
    }
    if (!hasFields(input, ['version', 'runs']) || input.version !== 1
        || !Array.isArray(input.runs) || input.runs.length > maximumRuns || !input.runs.every(isRun))
        return rejected();
    let failureCount = 0;
    let repeatedHttpStatus = null;
    for (const run of input.runs) {
        if (!run.failed)
            break;
        if (failureCount === 0)
            repeatedHttpStatus = run.httpStatus;
        else if (run.httpStatus !== repeatedHttpStatus)
            repeatedHttpStatus = null;
        failureCount++;
    }
    return JSON.stringify({ failureCount, repeatedHttpStatus });
}

return Object.freeze(exports);
})();

return Object.freeze({execute: modules["operations/internal/archive-endpoint-attention-host.js"].compareArchiveEndpointAttention});
})();

globalThis.RN$registerCallableModule("ArchiveEndpointAttentionCallable", function () {
  return {
    execute(token, request) {
      let response = null;
      try {
        response = globalThis.HealthMdArchiveEndpointAttentionHost.execute(request);
      } catch {
        // The native host reports a fixed rejection.
      }
      globalThis.__healthmdArchiveEndpointAttentionComplete(token, response);
    },
  };
});
