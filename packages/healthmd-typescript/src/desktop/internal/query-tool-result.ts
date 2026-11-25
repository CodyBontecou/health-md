import type { JsonValue } from '../../encoding/types.js';
import { exactScalars } from '../../encoding/numbers.js';
import { compareStrings } from '../../encoding/utf8.js';
import { uuidPattern } from './cli-option-parser.js';
import { field, object, string, text, textBlock, toolResult, legacyHistory, versionOne } from './mcp-tool-result.js';

const invalidHistory = 'History: invalid supplied evidence; historical access is unverified.';
const unsupportedHistory = 'History: unsupported assessment semantics, preserved opaquely; historical access is unverified.';
const suppliedHistory = 'History: supplied assessment metadata is unverified by this presenter; it is not current permission or full-history certification. See original metadata for timestamp, scope and sample-END evidence. Completed capture and empty results do not prove full history.';

export function isMcpQueryReceipt(value: JsonValue): boolean {
  const schema = string(field(value, 'schema'));
  return versionOne(field(value, 'schema_version')) &&
    (schema === 'healthmd.query_response' || schema === 'healthmd.mcp_query_pages');
}

/** Classify known native receipt shapes. Opaque backend values still need the native outcome. */
export function queryToolIsError(value: JsonValue): boolean | undefined {
  const error = field(value, 'error');
  if (isMcpQueryReceipt(value)) return error === undefined ? false : undefined;
  if (value.kind !== 'object' || error?.kind !== 'string') return undefined;
  const message = string(field(value, 'message'));
  if (error.value === 'healthmd_request_cancelled') {
    if (value.entries.length === 4 && message === 'The transient health query waiter was cancelled.' &&
        string(field(value, 'status')) === 'cancelled' &&
        string(field(value, 'operation_outcome')) === 'cancelled') return true;
    return undefined;
  }
  if (message === undefined) return undefined;
  const jobId = field(value, 'job_id');
  const wakeWindow = field(value, 'wake_window_seconds');
  if (value.entries.length !== 2 + Number(jobId !== undefined) + Number(wakeWindow !== undefined)) return undefined;
  if (jobId !== undefined && (jobId.kind !== 'string' || uuidPattern.exec(jobId.value)?.[0] !== jobId.value)) {
    return undefined;
  }
  if (wakeWindow !== undefined && (wakeWindow.kind !== 'number' ||
      exactScalars.parseSerdeNumber(wakeWindow.lexeme)?.representation !== 'unsigned_integer')) return undefined;
  return true;
}

function historyDisclosure(page: JsonValue): string {
  const assessment = field(field(page, 'metadata'), 'history_assessment');
  if (assessment === undefined) return legacyHistory;
  if (assessment.kind !== 'object') return invalidHistory;
  if (string(field(assessment, 'schema')) !== 'healthmd.history_assessment' ||
      !versionOne(field(assessment, 'schema_version'))) return unsupportedHistory;
  return suppliedHistory;
}

/** Present an existing query result. The caller owns authorization and any PNG bytes. */
export async function presentQueryToolResult(
  value: JsonValue,
  options: { isError: boolean; apps: boolean; pngBase64?: string; yieldToHost?: () => Promise<void> },
): Promise<JsonValue> {
  const content: JsonValue[] = [];
  if (options.pngBase64 !== undefined) {
    content.push(object({ data: text(options.pngBase64), mimeType: text('image/png'), type: text('image') }));
  }
  const valid = isMcpQueryReceipt(value);
  if (!options.isError && valid) {
    const grouped = field(value, 'pages');
    const pages = grouped?.kind === 'array' ? grouped.items : [value];
    const disclosures = new Set(pages.filter(page => string(field(page, 'schema')) === 'healthmd.query_response')
      .map(historyDisclosure));
    for (const message of [...disclosures].sort(compareStrings)) content.push(textBlock(message));
  }
  return toolResult(value, options.isError, content, options.apps && valid ? value : undefined, options.yieldToHost);
}
