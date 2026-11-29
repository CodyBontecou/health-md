import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { AgentDataCatalogFailure } from '../operations/internal/agent-data.js';
import { collectQueryPages } from '../operations/internal/query-pages.js';
import { pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from './internal/mcp-frames.js';
import { canonical, dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import { readBoundUnpairedDoctorResult } from './internal/local-read-only-doctor.js';
import { localReadOnlyInstructions } from './internal/mcp-catalog.js';
import type { AgentDataQueryCancellation } from './internal/mcp-query-waiters.js';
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

class SourceRecordsPageRejected extends Error {
  constructor(readonly outcome: SourceRecordsOutcome) { super('Native source-record page rejected.'); }
}

function replaceCursor(request: JsonValue, cursor: string): JsonValue {
  const page = member(request, 'page');
  if (request.kind !== 'object' || page?.kind !== 'object') return unavailable();
  return object({
    ...Object.fromEntries(request.entries.map(entry => [entry.key, entry.value])),
    page: object({ ...Object.fromEntries(page.entries.map(entry => [entry.key, entry.value])), cursor: text(cursor) }),
  });
}

/** Open each approved request once. The native cursor binds any continuation. */
export function prepareBoundSourceRecordsReader(
  marker: unknown, acquireResult: (requested: Uint8Array) => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
  allowContinuation = true,
  limits?: Parameters<typeof collectQueryPages>[2],
): (args: JsonValue) => Promise<{
  read(cancel?: AgentDataQueryCancellation): Promise<SourceRecordsOutcome>;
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
    let allPages: boolean;
    try {
      const keys = ['request', 'detail_level'];
      if (allowsContinuation && member(args, 'all_pages') !== undefined) keys.push('all_pages');
      const advanced = fields(args, keys);
      const operation = fields(member(advanced.get('request'), 'operation'), ['type']);
      if (!isText(operation.get('type'), 'source_record_listing')) return undefined;
      const normalized = await normalizeAdvancedQueryInvocation(args);
      if (!normalized.ok || normalized.detailLevel !== 'lossless' || (!allowsContinuation && normalized.allPages) ||
          !sameBytes(normalized.queryJsonUtf8, expected)) return undefined;
      allPages = normalized.allPages;
    } catch {
      return undefined;
    }
    const argumentsUtf8 = await canonical(args);
    if (expected !== approved || argumentsUtf8.length > 8192) return undefined;
    approved = undefined;
    let acquired = false;
    const binding = await losslessJson.parse(expected, { maximumBytes: 8192, yieldToHost });
    if (!binding.ok || binding.value.kind !== 'object') return unavailable();
    const request = binding.value;
    const initial = member(member(request, 'page'), 'cursor');

    async function readPage(query: Uint8Array, arguments_: Uint8Array, cancel?: AgentDataQueryCancellation) {
      if (cancel?.requested || query.length > 8192 || arguments_.length > 8192) return unavailable();
      try {
        const capability = await Reflect.apply(acquireResult, undefined,
          allowsContinuation ? [ownedBytes(query, 8192)] : []);
        if (cancel?.requested) return unavailable();
        return await readPrivateBoundSourceRecordsOutcomeV2(arguments_, capability, allowsContinuation);
      } catch {
        return unavailable();
      }
    }

    return {
      async read(cancel) {
        if (acquired) return unavailable();
        acquired = true;
        // The native port admits each individual page. Traversal belongs to this session.
        const initialCursor = initial?.kind === 'string' ? initial.value : null;
        if (!allPages) {
          const pageArguments = member(args, 'all_pages') === undefined ? argumentsUtf8 :
            await canonical(object({ request, detail_level: text('lossless') }));
          return readPage(expected, pageArguments, cancel);
        }
        try {
          const value = await collectQueryPages(initialCursor, async cursor => {
            const pageRequest = cursor === null || cursor === initialCursor ? request : replaceCursor(request, cursor);
            const outcome = await readPage(await canonical(pageRequest),
              await canonical(object({ request: pageRequest, detail_level: text('lossless') })), cancel);
            if (outcome.isError) throw new SourceRecordsPageRejected(outcome);
            return outcome.value;
          }, limits);
          return { value, isError: false };
        } catch (failure) {
          if (failure instanceof SourceRecordsPageRejected) return failure.outcome;
          if (failure instanceof AgentDataCatalogFailure) {
            return { value: object({ error: text(failure.code), message: text(failure.message) }), isError: true };
          }
          throw failure;
        }
      },
      async afterDelivery(outcome) {
        if (!allowsContinuation || outcome.isError) return;
        const cursor = member(allPages ? member(outcome.value, 'receipt') : outcome.value, 'next_cursor');
        if (cursor?.kind !== 'string') return;
        const next = await canonical(replaceCursor(request, cursor.value));
        if (next.length <= 8192) return () => { approved = next; };
      },
    };
  };
}

/** Present an admitted all-pages invocation without opening a second MCP session. */
export async function presentBoundSourceRecordsTraversal(
  requested: Uint8Array, apps: boolean,
  acquireResult: (requested: Uint8Array) => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
  limits?: Parameters<typeof collectQueryPages>[2],
): Promise<Uint8Array> {
  const bytes = ownedBytes(requested, 8192);
  const parsed = await losslessJson.parse(bytes, { maximumBytes: 8192, yieldToHost });
  if (!parsed.ok) return unavailable();
  const prepare = prepareBoundSourceRecordsReader(Object.freeze({
    schema: 'healthmd.private_local_read_only_source_records', schemaVersion: 2,
    hasRead: true, requestedQueryJsonUtf8: bytes,
  }), acquireResult, true, limits);
  const prepared = await prepare(object({
    request: parsed.value, detail_level: text('lossless'), all_pages: { kind: 'boolean', value: true },
  }));
  if (!prepared) return unavailable();
  const outcome = await prepared.read();
  return canonical(await presentQueryToolResult(outcome.value, { isError: outcome.isError, apps }));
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
