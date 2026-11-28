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

/** Snapshot the admitted request before polling the transport. The native owner is acquired at most once. */
export function prepareBoundSourceRecordsReader(
  marker: unknown, acquireResult: () => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
): (args: JsonValue) => Promise<(() => ReturnType<typeof readPrivateBoundSourceRecordsOutcomeV2>) | undefined> {
  const scope = dataFields(marker, ['schema', 'schemaVersion', 'hasRead', 'requestedQueryJsonUtf8']);
  if (!Object.isFrozen(marker) || scope.schema !== 'healthmd.private_local_read_only_source_records' ||
      scope.schemaVersion !== 1 || scope.hasRead !== true || typeof acquireResult !== 'function') return unavailable();
  const approvedRequested = ownedBytes(scope.requestedQueryJsonUtf8, 8192);
  if (!approvedRequested.length) return unavailable();
  let prepared = false;
  return async args => {
    if (prepared) return undefined;
    try {
      const advanced = fields(args, ['request', 'detail_level']);
      const operation = fields(member(advanced.get('request'), 'operation'), ['type']);
      if (!isText(operation.get('type'), 'source_record_listing')) return undefined;
      const normalized = await normalizeAdvancedQueryInvocation(args);
      if (!normalized.ok || normalized.detailLevel !== 'lossless' || normalized.allPages ||
          !sameBytes(normalized.queryJsonUtf8, approvedRequested)) return undefined;
    } catch {
      return undefined;
    }
    const argumentsUtf8 = await canonical(args);
    if (prepared || argumentsUtf8.length > 8192) return undefined;
    prepared = true;
    let acquired = false;
    return async () => {
      if (acquired) return unavailable();
      acquired = true;
      return readPrivateBoundSourceRecordsOutcomeV2(argumentsUtf8, await acquireResult());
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
      kind: 'sourceRecords', preparePage: prepareBoundSourceRecordsReader(marker, acquireResult),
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
    const readPage = await operation.preparePage(params.get('arguments')!);
    const outcome = await readPage?.();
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
