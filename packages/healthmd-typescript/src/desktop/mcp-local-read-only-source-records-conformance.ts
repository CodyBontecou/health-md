import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from './internal/mcp-frames.js';
import { canonical, dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import { readBoundUnpairedDoctorResult } from './internal/local-read-only-doctor.js';
import { localReadOnlyInstructions } from './internal/mcp-catalog.js';
import { presentQueryToolResult } from './internal/query-tool-result.js';
import { normalizeAdvancedQueryInvocation } from './private-ios-v3-source-records.js';
import {
  readPrivateBoundSourceRecordsOutcomeV2, type NativeBoundSourceRecordsQueryCapabilityV2,
} from './private-ios-v3-bound-source-records.js';

export class PrivateLocalReadOnlySourceRecordsScope extends Error {
  constructor() {
    super('Private local read-only source records unavailable.');
    this.name = 'PrivateLocalReadOnlySourceRecordsScope';
  }
}

const unavailable = (): never => { throw new PrivateLocalReadOnlySourceRecordsScope(); };

const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (value: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(value).map(([key, value]) => ({ key, value })),
});

function fields(value: JsonValue | undefined, keys: readonly string[]): Map<string, JsonValue> {
  if (value?.kind !== 'object' || value.entries.length !== keys.length) return unavailable();
  const result = new Map(value.entries.map(({ key, value }) => [key, value]));
  if (keys.some(key => !result.has(key))) return unavailable();
  return result;
}

function isText(value: JsonValue | undefined, wanted: string): boolean {
  return value?.kind === 'string' && value.value === wanted;
}

function member(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return value?.kind === 'object' ? value.entries.find(entry => entry.key === key)?.value : undefined;
}

const yieldToHost = async (): Promise<void> => {};

type SourceRecordsOutcome = Awaited<ReturnType<typeof readPrivateBoundSourceRecordsOutcomeV2>>;

/** Open each approved request once. Only a delivered native cursor can authorize the next request. */
export function prepareBoundSourceRecordsReader(
  marker: unknown, acquireResult: (requested: Uint8Array) => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
  allowContinuation = true,
): (args: JsonValue) => Promise<{
  read(): Promise<SourceRecordsOutcome>;
  afterDelivery(outcome: SourceRecordsOutcome): Promise<(() => void) | undefined>;
} | undefined> {
  const scope = dataFields(marker, ['schema', 'schemaVersion', 'hasRead', 'requestedQueryJsonUtf8']);
  if (!Object.isFrozen(marker) || scope.schema !== 'healthmd.private_local_read_only_source_records' ||
      (scope.schemaVersion !== 1 && !(allowContinuation && scope.schemaVersion === 2)) ||
      scope.hasRead !== true || typeof acquireResult !== 'function') return unavailable();
  const allowsContinuation = scope.schemaVersion === 2;
  let approved: Uint8Array | undefined = ownedBytes(scope.requestedQueryJsonUtf8, 8192);
  if (!approved.length) return unavailable();
  return async args => {
    const expected = approved;
    if (!expected) return undefined;
    try {
      const advanced = fields(args, ['request', 'detail_level']);
      const operation = fields(member(advanced.get('request'), 'operation'), ['type']);
      if (!isText(operation.get('type'), 'source_record_listing')) return undefined;
      const normalized = await normalizeAdvancedQueryInvocation(args);
      if (!normalized.ok || normalized.detailLevel !== 'lossless' || normalized.allPages ||
          !sameBytes(normalized.queryJsonUtf8, expected)) return undefined;
    } catch {
      return undefined;
    }
    const argumentsUtf8 = await canonical(args);
    if (expected !== approved || argumentsUtf8.length > 8192) return undefined;
    approved = undefined;
    let acquired = false;
    return {
      async read() {
        if (acquired) return unavailable();
        acquired = true;
        const capability = await Reflect.apply(acquireResult, undefined,
          allowsContinuation ? [ownedBytes(expected, 8192)] : []);
        return readPrivateBoundSourceRecordsOutcomeV2(argumentsUtf8, capability, allowsContinuation);
      },
      async afterDelivery(outcome) {
        if (!allowsContinuation || outcome.isError) return;
        const cursor = member(outcome.value, 'next_cursor');
        if (cursor?.kind !== 'string') return;
        const request = await losslessJson.parse(expected, { maximumBytes: 8192, yieldToHost });
        if (!request.ok || request.value.kind !== 'object') return unavailable();
        const page = member(request.value, 'page');
        if (page?.kind !== 'object') return unavailable();
        const next = await canonical(object({
          ...Object.fromEntries(request.value.entries.map(entry => [entry.key, entry.value])),
          page: object({ ...Object.fromEntries(page.entries.map(entry => [entry.key, entry.value])), cursor }),
        }));
        if (next.length <= 8192) return () => { approved = next; };
      },
    };
  };
}

/** Fixed synthetic LocalReadOnly transcript. The host supplies one already admitted V2 native result. */
export async function serveSyntheticLocalReadOnlySourceRecords(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  acquireResult: () => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
): Promise<void> {
  try {
    if (arguments.length !== 4) return unavailable();
    await serveLocalReadOnly(input, writeLine, {
      kind: 'sourceRecords', preparePage: prepareBoundSourceRecordsReader(marker, () => acquireResult(), false),
    });
  } catch {
    return unavailable();
  }
}

/** Fixed, separately admitted unpaired LocalReadOnly doctor transcript. */
export async function serveSyntheticLocalReadOnlyUnpairedDoctor(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  native: unknown,
): Promise<void> {
  try {
    if (arguments.length !== 4) return unavailable();
    const scope = dataFields(marker, ['schema', 'schemaVersion', 'hasRead']);
    if (!Object.isFrozen(marker) || scope.schema !== 'healthmd.private_local_read_only_unpaired_doctor' ||
        scope.schemaVersion !== 1 || scope.hasRead !== true) return unavailable();
    await serveLocalReadOnly(input, writeLine, { kind: 'unpairedDoctor', native });
  } catch {
    return unavailable();
  }
}

type Transcript =
  | { kind: 'sourceRecords'; preparePage: ReturnType<typeof prepareBoundSourceRecordsReader> }
  | { kind: 'unpairedDoctor'; native: unknown };


async function serveLocalReadOnly(
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  operation: Transcript,
): Promise<void> {
  const controls = operation.kind === 'sourceRecords'
    ? ['healthmd_query', 'healthmd_pairing_start', 'healthmd_export_files', 'healthmd_query']
    : ['healthmd_doctor', 'healthmd_pairing_start', 'healthmd_doctor'];
  const frameCount = controls.length + 2;
  let frameIndex = 0;
  const reply = async (id: number, content: Record<string, JsonValue>): Promise<void> => {
    const body = decodeUtf8(await canonical(object({ id: number(id), jsonrpc: text('2.0'), ...content })));
    if (body === undefined) return unavailable();
    await writeLine(body + '\n');
  };
  await pumpIncumbentAgentDataFrames(input, async frame => {
    const decoded = decodeUtf8(frame);
    const bytes = decoded === undefined ? undefined : encodeUtf8(trimIncumbentStdioText(decoded));
    const parsed = bytes && await losslessJson.parse(bytes, { maximumBytes: 8192, yieldToHost });
    if (!parsed?.ok) return unavailable();
    const index = frameIndex++;
    const request = fields(parsed.value, index === 1 ? ['jsonrpc', 'method'] : ['jsonrpc', 'id', 'method', 'params']);
    if (!isText(request.get('jsonrpc'), '2.0')) return unavailable();
    if (index === 1) {
      if (!isText(request.get('method'), 'notifications/initialized')) return unavailable();
      return;
    }
    const id = request.get('id');
    if (index >= frameCount || id?.kind !== 'number' || id.lexeme !== String(index === 0 ? 1 : index)) return unavailable();
    if (index === 0) {
      if (!isText(request.get('method'), 'initialize')) return unavailable();
      const params = fields(request.get('params'), ['protocolVersion', 'capabilities', 'clientInfo']);
      fields(params.get('capabilities'), []);
      const info = fields(params.get('clientInfo'), ['name', 'version']);
      if (!isText(params.get('protocolVersion'), '2025-11-25') ||
          !isText(info.get('name'), 'healthmd-c1-readonly-source-records') || !isText(info.get('version'), '1')) {
        return unavailable();
      }
      await reply(1, { result: object({
        capabilities: object({ tools: object({ listChanged: { kind: 'boolean', value: false } }) }),
        instructions: text(localReadOnlyInstructions), protocolVersion: text('2025-11-25'),
        serverInfo: object({ name: text('healthmd-mcp'), version: text('0.1.0-alpha.7') }),
      }) });
      return;
    }
    const params = fields(request.get('params'), ['name', 'arguments']);
    if (!isText(request.get('method'), 'tools/call') || !isText(params.get('name'), controls[index - 2]!)) {
      return unavailable();
    }
    if (index < frameCount - 1) {
      const argumentsValue = params.get('arguments');
      if (operation.kind === 'unpairedDoctor' && index === 2) {
        const unexpected = fields(argumentsValue, ['unexpected']).get('unexpected');
        if (unexpected?.kind !== 'boolean' || !unexpected.value) return unavailable();
      } else {
        fields(argumentsValue, []);
      }
      await reply(index, { error: object({
        code: number(-32602), message: text(index === 2 ? 'Invalid tool arguments' : 'Unknown tool'),
      }) });
      return;
    }
    if (operation.kind === 'unpairedDoctor') {
      fields(params.get('arguments'), []);
      await reply(index, { result: await readBoundUnpairedDoctorResult(operation.native) });
      return;
    }
    const prepared = await operation.preparePage(params.get('arguments')!);
    const outcome = await prepared?.read();
    if (!outcome || outcome.isError) return unavailable();
    const page = outcome.value;
    if (!isText(member(member(page, 'coverage'), 'status'), 'complete_empty')) return unavailable();
    for (const key of ['items', 'evidence', 'sources']) {
      const items = member(page, key);
      if (items?.kind !== 'array' || items.items.length !== 0) return unavailable();
    }
    await reply(5, { result: await presentQueryToolResult(page, { isError: false, apps: false }) });
  });
  if (frameIndex !== frameCount) return unavailable();
}
