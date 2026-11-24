import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { compareStrings, decodeUtf8 } from '../../encoding/utf8.js';
import { canonical } from './native-query.js';

const legacyHistory = 'History: legacy/unassessed. Completed capture and empty results do not prove full history.';
const invalidHistory = 'History: invalid supplied evidence; historical access is unverified.';
const unsupportedHistory = 'History: unsupported assessment semantics, preserved opaquely; historical access is unverified.';
const suppliedHistory = 'History: supplied assessment metadata is unverified by this presenter; it is not current permission or full-history certification. See original metadata for timestamp, scope and sample-END evidence. Completed capture and empty results do not prove full history.';

function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind === 'object') {
    for (let index = value.entries.length - 1; index >= 0; index--) {
      const entry = value.entries[index]!;
      if (entry.key === key) return entry.value;
    }
  }
  return undefined;
}
const string = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
const text = (value: string): JsonValue => ({ kind: 'string', value });
const object = (fields: Readonly<Record<string, JsonValue>>): JsonValue => ({
  kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })),
});
const textBlock = (value: string) => object({ text: text(value), type: text('text') });

function versionOne(value: JsonValue | undefined): boolean {
  if (value?.kind !== 'number') return false;
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  return parsed !== undefined && parsed.representation !== 'binary64' && parsed.decimal === '1';
}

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
  const compact = decodeUtf8(await canonical(value, options.yieldToHost));
  if (compact === undefined) throw new Error('Invalid MCP query result encoding.');
  const content = [textBlock(compact)];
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
  return object({
    content: { kind: 'array', items: content },
    isError: { kind: 'boolean', value: options.isError },
    ...(options.apps && valid ? { structuredContent: value } : {}),
  });
}
