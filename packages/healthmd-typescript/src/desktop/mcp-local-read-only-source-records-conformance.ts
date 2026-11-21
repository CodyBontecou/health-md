import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from './internal/mcp-frames.js';
import { canonical, dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import { normalizeAdvancedQueryInvocation } from './private-ios-v3-source-records.js';
import {
  readPrivateBoundSourceRecordsPageV2, type NativeBoundSourceRecordsQueryCapabilityV2,
} from './private-ios-v3-bound-source-records.js';

export class PrivateLocalReadOnlySourceRecordsScope extends Error {
  constructor() {
    super('Private local read-only source records unavailable.');
    this.name = 'PrivateLocalReadOnlySourceRecordsScope';
  }
}

const unavailable = (): never => { throw new PrivateLocalReadOnlySourceRecordsScope(); };
const instructions =
  "Use this local read-only Health.md surface for readiness and typed queries only. Pair the iPhone outside this MCP session with `healthmd direct pair`; pairing and file-export tools are unavailable here. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Queries use only the authenticated direct iPhone channel; no Health.md cloud or Mac app is required.";
const historyDisclosure =
  'History: supplied assessment metadata is unverified by this presenter; it is not current permission or full-history certification. See original metadata for timestamp, scope and sample-END evidence. Completed capture and empty results do not prove full history.';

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

/** Fixed synthetic LocalReadOnly transcript. The host supplies one already admitted V2 native result. */
export async function serveSyntheticLocalReadOnlySourceRecords(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  acquireResult: () => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
): Promise<void> {
  try {
    if (arguments.length !== 4 || typeof acquireResult !== 'function') return unavailable();
    const scope = dataFields(marker, ['schema', 'schemaVersion', 'hasRead', 'requestedQueryJsonUtf8']);
    if (!Object.isFrozen(marker) || scope.schema !== 'healthmd.private_local_read_only_source_records' ||
        scope.schemaVersion !== 1 || scope.hasRead !== true) return unavailable();
    const approvedRequested = ownedBytes(scope.requestedQueryJsonUtf8, 8192);
    if (approvedRequested.length === 0) return unavailable();
    await serveLocalReadOnly(input, writeLine, { kind: 'sourceRecords', approvedRequested, acquireResult });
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
  | { kind: 'sourceRecords'; approvedRequested: Uint8Array;
      acquireResult: () => Promise<NativeBoundSourceRecordsQueryCapabilityV2> }
  | { kind: 'unpairedDoctor'; native: unknown };

async function unpairedDoctor(native: unknown): Promise<JsonValue> {
  const port = dataFields(native, ['readUnpairedDoctor']);
  if (!Object.isFrozen(native) || typeof port.readUnpairedDoctor !== 'function') return unavailable();
  const pending: unknown = Reflect.apply(port.readUnpairedDoctor, native, []);
  if (!(pending instanceof Promise) || Object.getPrototypeOf(pending) !== Promise.prototype ||
      Object.hasOwn(pending, 'then') || Object.hasOwn(pending, 'constructor')) return unavailable();
  const proof: unknown = await pending;
  const status = dataFields(proof, ['source', 'wake']);
  if (!Object.isFrozen(proof) || status.source !== 'unpaired' || status.wake !== 'disabled_wait_only') {
    return unavailable();
  }
  const body = decodeUtf8(await canonical(object({
    schema: text('healthmd.direct_readiness'), schema_version: number(1),
    status: text('not_paired'), ready: { kind: 'boolean', value: false }, next_tool: { kind: 'null' },
    message: text('Run `healthmd direct pair` locally, then scan its QR from Sync > Direct CLI Access > Scan Pairing QR in foreground Health.md.'),
    wake: object({
      enabled: { kind: 'boolean', value: false }, timeout_seconds: number(0),
      enrollment: object({ state: text('unavailable'), mode: text('wait_only') }),
    }),
  })));
  if (body === undefined) return unavailable();
  return object({
    content: { kind: 'array', items: [object({ type: text('text'), text: text(body) })] },
    isError: { kind: 'boolean', value: false },
  });
}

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
        instructions: text(instructions), protocolVersion: text('2025-11-25'),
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
      await reply(index, { result: await unpairedDoctor(operation.native) });
      return;
    }
    const argumentsValue = params.get('arguments')!;
    const advanced = fields(argumentsValue, ['request', 'detail_level']);
    const requestedOperation = fields(member(advanced.get('request'), 'operation'), ['type']);
    if (!isText(requestedOperation.get('type'), 'source_record_listing')) return unavailable();
    const normalized = await normalizeAdvancedQueryInvocation(argumentsValue);
    if (!normalized.ok || normalized.detailLevel !== 'lossless' || normalized.allPages ||
        !sameBytes(normalized.queryJsonUtf8, operation.approvedRequested)) return unavailable();
    const argumentsUtf8 = await canonical(argumentsValue);
    const page = await readPrivateBoundSourceRecordsPageV2(argumentsUtf8, await operation.acquireResult());
    if (!isText(member(member(page, 'coverage'), 'status'), 'complete_empty')) return unavailable();
    for (const key of ['items', 'evidence', 'sources']) {
      const items = member(page, key);
      if (items?.kind !== 'array' || items.items.length !== 0) return unavailable();
    }
    const compact = decodeUtf8(await canonical(page));
    if (compact === undefined) return unavailable();
    await reply(5, { result: object({
      content: { kind: 'array', items: [
        object({ type: text('text'), text: text(compact) }),
        object({ type: text('text'), text: text(historyDisclosure) }),
      ] },
      isError: { kind: 'boolean', value: false },
    }) });
  });
  if (frameIndex !== frameCount) return unavailable();
}
