const maximumRuns = 256;
const maximumRequestLength = 16 * 1024;

interface Run {
  readonly failed: boolean;
  readonly httpStatus: number | null;
}

function hasFields(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function isRun(value: unknown): value is Run {
  if (!hasFields(value, ['failed', 'httpStatus']) || typeof value.failed !== 'boolean') return false;
  const status = value.httpStatus;
  return status === null || (typeof status === 'number' && Number.isInteger(status) && status >= 0 && status <= 999);
}

function rejected(): never {
  throw Error('archive_endpoint_attention_request_rejected');
}

/** The native host supplies newest-first failure flags and already parsed status codes. */
export function compareArchiveEndpointAttention(request: unknown): string {
  if (typeof request !== 'string' || request.length > maximumRequestLength) return rejected();
  let input: unknown;
  try {
    input = JSON.parse(request);
  } catch {
    return rejected();
  }
  if (!hasFields(input, ['version', 'runs']) || input.version !== 1
    || !Array.isArray(input.runs) || input.runs.length > maximumRuns || !input.runs.every(isRun)) return rejected();

  let failureCount = 0;
  let repeatedHttpStatus: number | null = null;
  for (const run of input.runs) {
    if (!run.failed) break;
    if (failureCount === 0) repeatedHttpStatus = run.httpStatus;
    else if (run.httpStatus !== repeatedHttpStatus) repeatedHttpStatus = null;
    failureCount++;
  }
  return JSON.stringify({ failureCount, repeatedHttpStatus });
}
