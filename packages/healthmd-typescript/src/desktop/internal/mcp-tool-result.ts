import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { decodeUtf8 } from '../../encoding/utf8.js';
import { canonical } from './native-query.js';

export const legacyHistory = 'History: legacy/unassessed. Completed capture and empty results do not prove full history.';

export function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind === 'object') {
    for (let index = value.entries.length - 1; index >= 0; index--) {
      const entry = value.entries[index]!;
      if (entry.key === key) return entry.value;
    }
  }
  return undefined;
}
export const string = (value: JsonValue | undefined) => value?.kind === 'string' ? value.value : undefined;
export const text = (value: string): JsonValue => ({ kind: 'string', value });
export const object = (fields: Readonly<Record<string, JsonValue>>): JsonValue => ({
  kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })),
});
export const textBlock = (value: string) => object({ text: text(value), type: text('text') });

export function versionOne(value: JsonValue | undefined): boolean {
  if (value?.kind !== 'number') return false;
  const parsed = exactScalars.parseSerdeNumber(value.lexeme);
  return parsed !== undefined && parsed.representation !== 'binary64' && parsed.decimal === '1';
}

export async function toolResult(
  value: JsonValue,
  isError: boolean,
  additional: readonly JsonValue[],
  structured?: JsonValue,
  yieldToHost?: () => Promise<void>,
): Promise<JsonValue> {
  const compact = decodeUtf8(await canonical(value, yieldToHost));
  if (compact === undefined) throw new Error('Invalid MCP result encoding.');
  return object({
    content: { kind: 'array', items: [textBlock(compact), ...additional] },
    isError: { kind: 'boolean', value: isError },
    ...(structured === undefined ? {} : { structuredContent: structured }),
  });
}
