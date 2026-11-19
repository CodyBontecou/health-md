import { dataFields, ownedBytes, sameBytes, canonical } from './internal/native-query.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { writeDesktopJson } from './json.js';

/** A qualified native owner supplies this purpose; no path/credential/transport selector exists. */
export interface NativeValidatedCoverageQueryCapability {
  readonly schema: 'healthmd.native_validated_coverage_query';
  readonly schemaVersion: 1;
  /** Native owns request UUID/time, trusted peer, protocol and complete response validation. */
  queryValidatedPage(queryJsonUtf8: Uint8Array): Promise<unknown>;
}

export class PrivateIosV3CoverageScope extends Error {
  constructor() {
    super('Private native coverage query unavailable.');
    this.name = 'PrivateIosV3CoverageScope';
  }
}

const unavailable = (): never => { throw new PrivateIosV3CoverageScope(); };
const tick = async (): Promise<void> => {};
const nil: JsonValue = { kind: 'null' };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (lexeme: string): JsonValue => ({ kind: 'number', lexeme });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});

function fields(value: JsonValue, keys: readonly string[]): Map<string, JsonValue> {
  if (value.kind !== 'object') return unavailable();
  const result = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (!keys.includes(entry.key)) return unavailable();
    result.set(entry.key, entry.value); // serde_json::Value: duplicate keys last-win.
  }
  if (result.size !== keys.length) return unavailable();
  return result;
}

function allAvailable(value: JsonValue): void {
  const members = fields(value, ['type']);
  const type = members.get('type')!;
  if (type.kind !== 'string' || type.value !== 'all_available') return unavailable();
}

function emptyArray(value: JsonValue): void {
  if (value.kind !== 'array' || value.items.length !== 0) return unavailable();
}
function integer(value: JsonValue, expected: '0' | '1'): void {
  if (value.kind !== 'number' || value.lexeme !== expected) return unavailable();
}
function string(value: JsonValue, expected: string): void {
  if (value.kind !== 'string' || value.value !== expected) return unavailable();
}

/** This profile guard supplements, and does not replace, the native query-page validator. */
function emptyCoveragePage(value: JsonValue): void {
  const page = fields(value, ['coverage', 'evidence', 'items', 'limitations', 'metadata',
    'next_cursor', 'packet', 'schema', 'schema_version', 'sources']);
  string(page.get('schema')!, 'healthmd.query_response');
  integer(page.get('schema_version')!, '1');
  for (const key of ['evidence', 'items', 'limitations', 'sources']) emptyArray(page.get(key)!);
  fields(page.get('metadata')!, []);
  if (page.get('next_cursor')!.kind !== 'null' || page.get('packet')!.kind !== 'null') return unavailable();
  const coverage = fields(page.get('coverage')!, ['days_considered', 'days_with_values', 'missing', 'status']);
  integer(coverage.get('days_considered')!, '0');
  integer(coverage.get('days_with_values')!, '0');
  emptyArray(coverage.get('missing')!);
  string(coverage.get('status')!, 'complete_empty');
}

/** Conversion occurs only after admission of this exact 0/1-integer response profile. */
function desktopValue(value: JsonValue): unknown {
  switch (value.kind) {
    case 'null': return null;
    case 'boolean': return value.value;
    case 'string': return value.value;
    case 'number':
      if (value.lexeme === '0') return 0;
      if (value.lexeme === '1') return 1;
      return unavailable();
    case 'array': return value.items.map(desktopValue);
    case 'object': {
      const result: Record<string, unknown> = Object.create(null);
      for (const entry of value.entries) result[entry.key] = desktopValue(entry.value);
      return result;
    }
  }
}

/** Private single-page all-available/summary/complete_empty slice; no public CLI routing. */
export async function executePrivateCoverageQuery(
  argumentsUtf8: Uint8Array, capability: NativeValidatedCoverageQueryCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 0 }>> {
  try {
    // 8KiB is this private argument profile boundary, not a new public CLI product quota.
    const input = ownedBytes(argumentsUtf8, 8_192);
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedPage']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_coverage_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedPage !== 'function') return unavailable();
    const parsed = await losslessJson.parse(input, { maximumBytes: 8_192, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    const scope = fields(parsed.value, ['dates', 'metrics']);
    allAvailable(scope.get('dates')!);
    allAvailable(scope.get('metrics')!);
    // These defaults/type are source-owned query_invocation(healthmd_coverage), not a fixture output.
    const request = await canonical(object([
      ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
      ['dates', scope.get('dates')!], ['metrics', scope.get('metrics')!],
      ['sources', object([['type', text('all_available')]])],
      ['operation', object([['type', text('coverage')]])],
      ['page', object([['cursor', nil], ['max_bytes', number('262144')], ['max_items', number('250')]])],
    ]));
    const raw = await Reflect.apply(native.queryValidatedPage, capability, [ownedBytes(request, 8_192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8']);
    if (reply.schema !== 'healthmd.native_validated_query_page' || reply.schemaVersion !== 1) return unavailable();
    // Detach both byte views before any parser yield or later external mutation.
    const boundQuery = ownedBytes(reply.queryJsonUtf8, 8_192);
    const response = ownedBytes(reply.responseJsonUtf8, 262_144);
    if (!sameBytes(boundQuery, request)) return unavailable();
    const page = await losslessJson.parse(response, { maximumBytes: 262_144, yieldToHost: tick });
    if (!page.ok) return unavailable();
    emptyCoveragePage(page.value);
    let stdout = '';
    writeDesktopJson(desktopValue(page.value), {
      stdout: { write(value) { stdout += value; } },
      stderr: { write() { return unavailable(); } },
    });
    return Object.freeze({ stdout, stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
