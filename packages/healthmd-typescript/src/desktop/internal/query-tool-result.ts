import type { JsonValue } from '../../encoding/types.js';
import { compareStrings } from '../../encoding/utf8.js';
import { field, object, string, text, textBlock, toolResult, legacyHistory, versionOne } from './mcp-tool-result.js';

const invalidHistory = 'History: invalid supplied evidence; historical access is unverified.';
const unsupportedHistory = 'History: unsupported assessment semantics, preserved opaquely; historical access is unverified.';
const suppliedHistory = 'History: supplied assessment metadata is unverified by this presenter; it is not current permission or full-history certification. See original metadata for timestamp, scope and sample-END evidence. Completed capture and empty results do not prove full history.';

export function isMcpQueryReceipt(value: JsonValue): boolean {
  const schema = string(field(value, 'schema'));
  return versionOne(field(value, 'schema_version')) &&
    (schema === 'healthmd.query_response' || schema === 'healthmd.mcp_query_pages');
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
