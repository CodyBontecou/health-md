import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { directCatalog } from '../generated/direct-catalog.js';
import { catalogDeclarations } from '../operations/schema.js';
import { localDirectPairingQrHtml } from '../generated/localdirect-pairing-qr.js';
import { localDirectQueryVisualizationHtml } from '../generated/localdirect-query-visualization.js';
import {
  normalizePrivatePeriodComparisonArguments, readPrivatePeriodComparisonPage,
  type NativeValidatedPeriodComparisonQueryCapability,
} from './private-ios-v3-period-comparison.js';
import { AgentDataQueryWaiters } from './internal/mcp-query-waiters.js';
import { readBoundUnpairedDoctorResult, readBoundUnpairedStatusResult } from './internal/local-read-only-doctor.js';
import { prepareBoundSourceRecordsReader } from './mcp-local-read-only-source-records-conformance.js';
import type { NativeBoundSourceRecordsQueryCapabilityV2 } from './private-ios-v3-bound-source-records.js';
import { dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import {
  localReadOnlyInstructions, mcpToolDeclarations, pairingQrUri, queryVisualizationUri,
} from './internal/mcp-catalog.js';
import { presentQueryToolResult } from './internal/query-tool-result.js';
import { encodeDirectV2IdleSourceStatusResponse } from '../protocol/direct-v2-idle-source-status-response.js';
import { incumbentMaximumDecodedBytes, pumpIncumbentAgentDataFrames, trimIncumbentStdioText } from './internal/mcp-frames.js';

declare const TextDecoder: new (encoding: 'utf-8', options: { ignoreBOM: true }) => {
  decode(bytes: Uint8Array): string;
};

export class PrivateLocalDirectCapabilitiesScope extends Error {
  constructor() {
    super('Private LocalDirect MCP capabilities unavailable.');
    this.name = 'PrivateLocalDirectCapabilitiesScope';
  }
}

const nil: JsonValue = { kind: 'null' };
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const bool = (value: boolean): JsonValue => ({ kind: 'boolean', value });
const list = (items: readonly JsonValue[]): JsonValue => ({ kind: 'array', items });
const object = (values: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(values).map(([key, value]) => ({ key, value })),
});
const version = '2025-11-25';
const instructions = "For an unpaired iPhone, call healthmd_pairing_start. Its negotiated MCP App renders the native image/png QR inline; if the host does not support MCP Apps, render the returned image directly. Tell the user to scan it from Health.md's Direct CLI Access screen, and poll healthmd_pairing_status; never run healthmd setup codex, healthmd direct pair, or reconstruct terminal QR glyphs from an MCP client. External custom-URL opens are not pairing consent. Android pairing remains an explicit out-of-MCP `healthmd direct pair` workflow. Keep Health.md foreground on the paired phone. On iPhone, use fixed typed tools directly: healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. On iPhone or Android, healthmd_export_raw captures the complete supported public and user-authorized corpus into a private job-bound artifact; traverse it only with healthmd_raw_artifact_read. No Health.md Mac app or health-data cloud is required.";

function directCapabilities(profile: 'local_direct' | 'local_read_only'): JsonValue {
  const local = profile === 'local_direct';
  const fallbacks = ['authoritative_json', 'text', 'png_metric_chart', 'mcp_app_html'];
  if (local) fallbacks.push('png_pairing_qr');
  return object({
    schema: text('healthmd.mcp_capabilities'),
    schema_version: number(1),
    surface_profile: text(profile),
    source_kind: text('paired_mobile'),
    transport: text('authenticated_encrypted_mobile_direct'),
    iphone_must_be_foreground: bool(true),
    requires_foreground_source: bool(true),
    supports_queries: bool(true),
    supports_local_pairing: bool(local),
    supports_local_file_exports: bool(local),
    supports_local_raw_exports: bool(local),
    raw_export: object({
      scope: text('all_public_authorized'),
      artifact_access: text('job_bound_bounded_base64_chunks'),
      arbitrary_file_read: bool(false),
      remote_available: bool(false),
    }),
    operations: list((local ? directCatalog : catalogDeclarations(profile)).map(tool => text(tool.name))),
    query_tool_guidance: object({
      typed_tools_are_preferred: bool(true),
      sleep: text('healthmd_sleep_sessions'),
      workouts: text('healthmd_workouts'),
      metric_series: text('healthmd_metric_chart'),
      coverage: text('healthmd_coverage'),
      advanced_fallback: text('healthmd_query'),
      schema_command: text('healthmd mcp schema <tool-name>'),
      shell_extract_is_not_typed_query: bool(true),
      minimal_sleep_arguments: object({
        dates: object({
          type: text('exact'),
          range: object({ start_date: text('2026-07-22'), end_date: text('2026-07-28') }),
        }),
        all_pages: bool(true),
      }),
      example_dates_are_illustrative: bool(true),
    }),
    query_limits: object({
      maximum_days_per_request: number(366_000),
      maximum_metric_ids: number(512),
      maximum_page_items: number(1_000),
      maximum_page_bytes: number(1_048_576),
      maximum_all_pages: number(4_096),
      maximum_aggregate_bytes: number(2_097_152),
      all_available_is_logically_unbounded: bool(true),
    }),
    result_fallbacks: list(fallbacks.map(text)),
  });
}

const capabilities = directCapabilities('local_direct');
const readOnlyCapabilities = directCapabilities('local_read_only');

function member(value: JsonValue | undefined, key: string): JsonValue | undefined {
  if (value?.kind !== 'object') return undefined;
  for (let index = value.entries.length - 1; index >= 0; index -= 1) {
    const entry = value.entries[index]!;
    if (entry.key === key) return entry.value;
  }
  return undefined;
}

function string(value: JsonValue | undefined): string | undefined {
  return value?.kind === 'string' ? value.value : undefined;
}

function empty(value: JsonValue | undefined): boolean {
  return value?.kind === 'object' && value.entries.length === 0;
}

function objectFields(value: JsonValue | undefined, keys: readonly string[]): boolean {
  if (value?.kind !== 'object' || value.entries.length !== keys.length) return false;
  return keys.every(key => value.entries.some(entry => entry.key === key));
}

type Route = 'local_direct_mcp_doctor' | 'local_direct_mcp_capabilities' | 'local_direct_mcp_metrics' | 'local_direct_mcp_period_comparison' |
  'local_direct_mcp_period_comparison_cancellation' | 'local_direct_mcp_period_comparison_eof' |
  'local_direct_mcp_period_comparison_ping_pending' |
  'local_direct_mcp_apps_metadata' | 'local_direct_mcp_apps_resource' | 'local_direct_mcp_apps_tools_list' |
  'local_direct_mcp_apps_period_comparison' | 'local_read_only_mcp_apps_tools_list' |
  'local_read_only_mcp_apps_resources' | 'local_read_only_mcp_discovery' |
  'local_read_only_mcp_metadata_session' | 'local_read_only_mcp_metadata_with_unpaired_doctor' |
  'local_read_only_mcp_metadata_with_unpaired_source';

function callerReadScope(marker: unknown, expected: Route): boolean {
  try {
    if (marker !== null && typeof marker === 'object' && Object.isFrozen(marker) &&
        Reflect.ownKeys(marker).length === 3) {
      const prototype = Object.getPrototypeOf(marker);
      if (prototype === Object.prototype || prototype === null) {
        const fields = ['version', 'route', 'hasRead'].map(key => Object.getOwnPropertyDescriptor(marker, key));
        if (fields.every(field => field && Object.hasOwn(field, 'value'))) {
          const [scope, route, hasRead] = fields.map(field => field?.value as unknown);
          if (scope === 1 && route === expected && typeof hasRead === 'boolean') {
            return hasRead;
          }
        }
      }
    }
  } catch {
    // Reflection failures use the same fixed diagnostic.
  }
  throw new PrivateLocalDirectCapabilitiesScope();
}

async function canonicalText(value: JsonValue): Promise<string> {
  const bytes: Uint8Array[] = [];
  let size = 0;
  await losslessJson.writeCanonical(value, {
    async write(chunk) { bytes.push(chunk); size += chunk.length; },
  }, async () => {});
  const output = new Uint8Array(size);
  let at = 0;
  for (const chunk of bytes) { output.set(chunk, at); at += chunk.length; }
  const decoded = decodeUtf8(output);
  if (decoded === undefined) throw new PrivateLocalDirectCapabilitiesScope();
  return decoded;
}

const appsExtension = 'io.modelcontextprotocol/ui';
const appsMime = 'text/html;profile=mcp-app';

function requestedAppsCapability(value: JsonValue | undefined): boolean {
  const extensions = member(value, 'extensions');
  const app = member(extensions, appsExtension);
  const mimeTypes = member(app, 'mimeTypes');
  return objectFields(value, ['extensions']) && objectFields(extensions, [appsExtension]) &&
    objectFields(app, ['mimeTypes']) && mimeTypes?.kind === 'array' &&
    mimeTypes.items.length === 1 && string(mimeTypes.items[0]) === appsMime;
}

function initializeCapabilities(apps: boolean): JsonValue {
  const tools = object({ listChanged: bool(false) });
  if (!apps) return object({ tools });
  return object({
    tools,
    resources: object({ listChanged: bool(false), subscribe: bool(false) }),
    extensions: object({ [appsExtension]: object({ mimeTypes: list([text(appsMime)]) }) }),
  });
}

function initializeResult(protocol: string, guidance: string, apps: boolean): JsonValue {
  return object({ capabilities: initializeCapabilities(apps), instructions: text(guidance),
    protocolVersion: text(protocol), serverInfo: object({ name: text('healthmd-mcp'), version: text('0.1.0-alpha.7') }) });
}

function appsResourceMetadata(): JsonValue {
  return object({ ui: object({
    csp: object({ connectDomains: list([]), resourceDomains: list([]), frameDomains: list([]), baseUriDomains: list([]) }),
    prefersBorder: bool(true),
  }) });
}

function resourceDeclaration(uri: string, name: string, description: string): JsonValue {
  return object({ uri: text(uri), name: text(name), description: text(description), mimeType: text(appsMime),
    _meta: appsResourceMetadata() });
}

function resourceResult(uri: string, html: string): JsonValue {
  return object({ contents: list([object({ uri: text(uri), mimeType: text(appsMime), text: text(html),
    _meta: appsResourceMetadata() })]) });
}

async function textToolResult(value: JsonValue): Promise<JsonValue> {
  return object({ content: list([object({ text: text(await canonicalText(value)), type: text('text') })]),
    isError: bool(false) });
}

const queryVisualizationResource = resourceDeclaration(queryVisualizationUri, 'Health.md query visualization',
  'Interactive factual health charts, coverage, evidence, limitations, and export receipts when supported by the active Health.md data source.');
const localReadOnlyResources = list([queryVisualizationResource]);
const localDirectResources = list([
  queryVisualizationResource,
  resourceDeclaration(pairingQrUri, 'Health.md iPhone pairing QR',
    'Inline rendering for the short-lived local iPhone pairing QR image.'),
]);

/** Qualifies negotiation and resource declarations for the fixed LocalDirect metadata-only session. */
export async function serveSyntheticLocalDirectAppsMetadata(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_direct_mcp_apps_metadata')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'apps_metadata');
}

/** Qualifies only the registered static visualization text over a private LocalDirect session. */
export async function serveSyntheticLocalDirectAppsResource(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_direct_mcp_apps_resource')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'apps_resource');
}

async function stdioTools(profile: 'local_direct' | 'local_read_only', appsNegotiated: boolean): Promise<JsonValue> {
  const tools = mcpToolDeclarations(profile, appsNegotiated);
  // The pinned generated declaration literal uses only exact safe integer lexemes.
  // The lossless response writer then preserves the native JSON token and array order.
  const bytes = encodeUtf8(JSON.stringify(tools));
  const parsed = bytes === undefined ? undefined :
    await losslessJson.parse(bytes, { maximumBytes: 65_536, yieldToHost: async () => {} });
  if (!parsed?.ok || parsed.value.kind !== 'array' ||
      parsed.value.items.length !== (profile === 'local_direct' ? 21 : 13)) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  return parsed.value;
}

/** Qualifies only ordinary LocalDirect tool declarations, with or without Apps negotiation. */
export async function serveSyntheticLocalDirectAppsToolsList(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_direct_mcp_apps_tools_list')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'apps_tools_list');
}

/** Qualifies the fixed LocalReadOnly catalog over stdio without an operation backend. */
export async function serveSyntheticLocalReadOnlyAppsToolsList(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_read_only_mcp_apps_tools_list')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'read_only_apps_tools_list');
}

/** Qualifies only the fixed visualization resource on the local read-only surface. */
export async function serveSyntheticLocalReadOnlyAppsResources(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_read_only_mcp_apps_resources')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'read_only_apps_resources');
}

/** Qualifies only the local read-only capabilities and metric declarations without a backend. */
export async function serveSyntheticLocalReadOnlyDiscovery(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_read_only_mcp_discovery')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveLocalDirect(true, input, writeLine, 'read_only_discovery');
}

/** Runs the local read-only metadata dispatcher without a tool backend. */
export async function serveSyntheticLocalReadOnlyMetadataSession(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3 || !callerReadScope(marker, 'local_read_only_mcp_metadata_session')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveReadOnlyMetadata(input, writeLine);
}

/** Adds only the bound unpaired doctor operation to the guarded metadata session. */
export async function serveSyntheticLocalReadOnlyMetadataWithUnpairedDoctor(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>, native: unknown,
): Promise<void> {
  if (arguments.length !== 4 || !callerReadScope(marker, 'local_read_only_mcp_metadata_with_unpaired_doctor')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  await serveReadOnlyMetadata(input, writeLine, new Map([
    ['healthmd_doctor', withoutToolArguments(() => readBoundUnpairedDoctorResult(native))],
  ]));
}

/** Admit separately bound doctor and status observations into one read-only session. */
export async function serveSyntheticLocalReadOnlyMetadataWithUnpairedSource(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>, native: unknown,
): Promise<void> {
  if (arguments.length !== 4 || !callerReadScope(marker, 'local_read_only_mcp_metadata_with_unpaired_source')) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  const port = (name: 'doctor' | 'status'): unknown => {
    const ports = dataFields(native, ['doctor', 'status']);
    if (!Object.isFrozen(native)) throw new PrivateLocalDirectCapabilitiesScope();
    return ports[name];
  };
  await serveReadOnlyMetadata(input, writeLine, new Map([
    ['healthmd_doctor', withoutToolArguments(() => readBoundUnpairedDoctorResult(port('doctor')))],
    ['healthmd_status', withoutToolArguments(() => readBoundUnpairedStatusResult(port('status')))],
  ]));
}

/** Compose one native-admitted source-record listing with the guarded read-only metadata session. */
export async function serveSyntheticLocalReadOnlyMetadataWithSourceRecords(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
  acquireResult: (requested: Uint8Array) => Promise<NativeBoundSourceRecordsQueryCapabilityV2>,
): Promise<void> {
  if (arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  let preparePage: ReturnType<typeof prepareBoundSourceRecordsReader>;
  try { preparePage = prepareBoundSourceRecordsReader(marker, acquireResult); }
  catch { throw new PrivateLocalDirectCapabilitiesScope(); }
  await serveReadOnlyMetadata(input, writeLine, undefined, preparePage);
}

type SourceTool = (args: JsonValue, apps: boolean) => Promise<JsonValue | undefined>;

function withoutToolArguments(read: () => Promise<JsonValue>): SourceTool {
  return async args => empty(args) ? read() : undefined;
}

async function serveReadOnlyMetadata(
  input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
  sourceTools?: ReadonlyMap<string, SourceTool>,
  prepareSourceRecords?: ReturnType<typeof prepareBoundSourceRecordsReader>,
): Promise<void> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const used = new Set<string>();
  const waiters = prepareSourceRecords && new AgentDataQueryWaiters();
  let writes = Promise.resolve();
  let apps = false;
  const respond = (id: JsonValue, body: Record<string, JsonValue>) => {
    writes = writes.then(async () => {
      await writeLine(await canonicalText(object({ id, jsonrpc: text('2.0'), ...body })) + '\n');
    });
    return writes;
  };
  const success = (id: JsonValue, result: JsonValue) => respond(id, { result });
  const error = (id: JsonValue, code: number, message: string) =>
    respond(id, { error: object({ code: number(code), message: text(message) }) });

  const pumping = pumpIncumbentAgentDataFrames(input, async frame => {
    const bytes = encodeUtf8(trimIncumbentStdioText(decoder.decode(frame)));
    if (bytes?.length === 0) return;
    const parsed = bytes && await losslessJson.parse(bytes, {
      maximumBytes: incumbentMaximumDecodedBytes, yieldToHost: async () => {},
    });
    if (!parsed?.ok) return error(nil, -32700, 'Parse error');
    const request = parsed.value;
    const id = member(request, 'id');
    const methodValue = member(request, 'method');
    const method = string(methodValue);
    if (method === 'notifications/cancelled') {
      const target = member(member(request, 'params'), 'requestId');
      const cancelKey = waiters && target && await requestKey(target);
      if (cancelKey !== undefined) waiters?.cancel(cancelKey);
      return;
    }
    if (id === undefined && methodValue !== undefined) return;
    if (string(member(request, 'jsonrpc')) !== '2.0') return error(nil, -32600, 'Invalid request');
    if (method === undefined) return error(id ?? nil, -32600, 'Invalid request');
    if (id === undefined) return;
    const key = await requestKey(id);
    if (key === undefined) return error(id, -32600, 'Invalid request');
    if (used.has(key)) return error(id, -32600, 'Duplicate request identifier');
    if (used.size >= 16_384) return error(id, -32001, 'Session request limit exceeded');
    used.add(key);

    const params = member(request, 'params');
    switch (method) {
      case 'initialize': {
        const protocol = string(member(params, 'protocolVersion'));
        if (protocol !== '2024-11-05' && protocol !== '2025-03-26' && protocol !== '2025-06-18' && protocol !== version) {
          return error(id, -32602, 'Unsupported MCP protocol version');
        }
        const mimeTypes = member(member(member(member(params, 'capabilities'), 'extensions'), appsExtension), 'mimeTypes');
        apps = mimeTypes?.kind === 'array' && mimeTypes.items.some(item => string(item) === appsMime);
        return success(id, initializeResult(protocol, localReadOnlyInstructions, apps));
      }
      case 'ping': return success(id, object({}));
      case 'tools/list': return success(id, object({ tools: await stdioTools('local_read_only', apps) }));
      case 'resources/list':
        if (apps) return success(id, object({ resources: localReadOnlyResources }));
        break;
      case 'resources/read':
        if (!apps) break;
        if (string(member(params, 'uri')) !== queryVisualizationUri) return error(id, -32601, 'Unknown resource URI');
        return success(id, resourceResult(queryVisualizationUri, localDirectQueryVisualizationHtml));
      case 'tools/call': {
        const tool = string(member(params, 'name'));
        const args = member(params, 'arguments') ?? object({});
        if (tool === 'healthmd_query' && prepareSourceRecords && waiters) {
          await writes;
          const prepared = await prepareSourceRecords(args);
          if (!prepared) return error(id, -32602, 'Invalid tool arguments');
          const queryApps = apps;
          const started = waiters.start(key, async cancel => {
            const work = prepared.read(cancel).then(async outcome => cancel.requested ? undefined : {
              result: await presentQueryToolResult(outcome.value, { isError: outcome.isError, apps: queryApps }),
              afterDelivery: await prepared.afterDelivery(outcome),
            });
            try {
              const result = await Promise.race([work, cancel.whenRequested.then(() => undefined)]);
              if (cancel.requested) {
                await success(id, await presentQueryToolResult(object({
                  error: text('healthmd_request_cancelled'),
                  message: text('The transient health query waiter was cancelled.'),
                  operation_outcome: text('cancelled'),
                  status: text('cancelled'),
                }), { isError: true, apps: queryApps }));
              } else if (result) {
                await success(id, result.result);
                result.afterDelivery?.();
              }
            } catch {
              throw new PrivateLocalDirectCapabilitiesScope();
            } finally {
              // The caller can stop waiting while the owning native operation still settles.
              await work.catch(() => {});
            }
          });
          if (started !== 'started') throw new PrivateLocalDirectCapabilitiesScope();
          return;
        }
        const readSource = tool === undefined ? undefined : sourceTools?.get(tool);
        if (tool !== 'healthmd_capabilities' && tool !== 'healthmd_metrics' && !readSource) {
          return error(id, -32602, 'Unknown tool');
        }
        if (readSource) {
          let result: JsonValue | undefined;
          try { result = await readSource(args, apps); }
          catch { throw new PrivateLocalDirectCapabilitiesScope(); }
          if (result === undefined) return error(id, -32602, 'Invalid tool arguments');
          return success(id, result);
        }
        if (!empty(args)) return error(id, -32602, 'Invalid tool arguments');
        const value = tool === 'healthmd_metrics' ? await localDirectMetrics() : readOnlyCapabilities;
        return success(id, await textToolResult(value));
      }
    }
    return error(id, -32601, 'Method not found');
  });
  try { await pumping; }
  finally { await waiters?.close(); }
}

async function requestKey(id: JsonValue): Promise<string | undefined> {
  if (id.kind === 'number') {
    const parsed = exactScalars.parseSerdeNumber(id.lexeme);
    if (parsed && parsed.representation !== 'binary64' && exactScalars.parseI64(parsed.decimal) !== undefined) return parsed.decimal;
  } else if (id.kind === 'string' && (encodeUtf8(id.value)?.length ?? Infinity) <= 128) {
    const key = await canonicalText(id);
    if ((encodeUtf8(key)?.length ?? Infinity) <= 128) return key;
  }
  return undefined;
}

/** Serves the reviewed no-UI fixture using a prior host scope marker. No operation backend is accepted. */
export async function serveSyntheticLocalDirectCapabilities(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3) throw new PrivateLocalDirectCapabilitiesScope();
  await serveLocalDirect(callerReadScope(marker, 'local_direct_mcp_capabilities'), input, writeLine);
}

/** Fixed local registry metadata only; no operation backend or native resource capability is accepted. */
export async function serveSyntheticLocalDirectMetrics(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
): Promise<void> {
  if (arguments.length !== 3) throw new PrivateLocalDirectCapabilitiesScope();
  await serveLocalDirect(callerReadScope(marker, 'local_direct_mcp_metrics'), input, writeLine, undefined, { kind: 'metrics' });
}

/** Private native owner supplies only its bound canonical synthetic idle status frame. */
export interface NativeBoundAndroidV2IdleStatusPort {
  readBoundAndroidV2IdleStatus(): Promise<Uint8Array>;
}

async function localDirectDoctor(port: NativeBoundAndroidV2IdleStatusPort): Promise<JsonValue> {
  try {
    const { readBoundAndroidV2IdleStatus: read } = dataFields(port, ['readBoundAndroidV2IdleStatus']);
    if (!Object.isFrozen(port) || typeof read !== 'function') {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    const reply: unknown = Reflect.apply(read, port, []);
    if (reply === null || typeof reply !== 'object' ||
        Object.getPrototypeOf(reply) !== Promise.prototype ||
        Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    const raw = ownedBytes(await Promise.prototype.then.call(reply), 355);
    const parsed = await losslessJson.parse(raw, { maximumBytes: 355, yieldToHost: async () => {} });
    if (!parsed.ok) throw new PrivateLocalDirectCapabilitiesScope();
    const payload = member(parsed.value, 'payload');
    const protectedData = member(payload, 'protected_data_available');
    if (protectedData?.kind !== 'boolean' ||
        !sameBytes(raw, await encodeDirectV2IdleSourceStatusResponse(protectedData.value))) {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    // The existing encoder closes admission to the two actual canonical native idle frames.
    // Fields below come from that owned parsed frame, never from precomputed doctor output.
    const products = member(payload, 'available_products');
    const appActive = member(payload, 'app_active');
    const exporting = member(payload, 'export_in_progress');
    const name = member(member(payload, 'source'), 'display_name');
    if (products?.kind !== 'array' || appActive?.kind !== 'boolean' ||
        exporting?.kind !== 'boolean' || name?.kind !== 'string') {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    const supported = products.items.some(product => string(product) === 'android_provider_native_snapshot_v1');
    const ready = appActive.value && protectedData.value && supported;
    // Source: DirectIphoneBackend::status_value Android branch, with the owning test's disabled wake.
    return object({
      schema: text('healthmd.direct_readiness'), schema_version: number(1),
      status: text(ready ? 'ready' : 'unavailable'), ready: bool(ready),
      query_ready: bool(false), raw_export_ready: bool(ready),
      message: text(ready
        ? 'The authenticated direct Android raw-export service is ready; typed queries are unsupported.'
        : 'The Android direct raw-export service is not ready. Keep Health.md foreground with Direct CLI Access enabled.'),
      device_name: name, application_protocol_version: number(2), port: number(17_647),
      app_active: appActive, protected_data_available: protectedData,
      export_in_progress: exporting, available_products: products,
      active_job_id: member(payload, 'active_job_id') ?? nil,
      wake: object({ enabled: bool(false) }),
    });
  } catch {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
}

/** One native read after admission; no credentials, trust, wake or client/transport authority. */
export async function serveSyntheticLocalDirectDoctor(
  marker: unknown, input: AsyncIterable<Uint8Array>, writeLine: (line: string) => Promise<void>,
  nativeStatusPort: NativeBoundAndroidV2IdleStatusPort,
): Promise<void> {
  if (arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  const hasRead = callerReadScope(marker, 'local_direct_mcp_doctor');
  await serveLocalDirect(hasRead, input, writeLine, undefined, { kind: 'doctor', port: nativeStatusPort });
}

function registryMember(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!Object.hasOwn(descriptor, 'value')) throw new PrivateLocalDirectCapabilitiesScope();
  return descriptor.value as unknown;
}

function registryScalar(value: unknown): JsonValue {
  if (value === undefined || value === null) return nil;
  if (typeof value === 'string') return text(value);
  if (typeof value === 'boolean') return bool(value);
  throw new PrivateLocalDirectCapabilitiesScope();
}

/** Source-adapted from native metric_catalog; source array order and explicit nulls are retained. */
async function localDirectMetrics(): Promise<JsonValue> {
  // Loaded only after initialized caller/read-scope and argument admission; old factories do not load it.
  const { inventories } = await import('../generated/registry.js');
  const inventory = inventories.find(row => row.sha256 === '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99');
  const document: unknown = inventory?.document;
  const metrics = registryMember(document, 'metrics');
  if (registryMember(document, 'registry_version') !== 1 || !Array.isArray(metrics)) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
  const selected: JsonValue[] = [];
  for (const metric of metrics) {
    const apple = registryMember(metric, 'apple');
    if (registryMember(apple, 'status') !== 'backed') continue;
    selected.push(object({
      metric_id: registryScalar(registryMember(metric, 'semantic_id')),
      display_name: registryScalar(registryMember(metric, 'reference_name')),
      category: registryScalar(registryMember(apple, 'category_id')),
      unit: registryScalar(registryMember(apple, 'unit')),
      default_enabled: registryScalar(registryMember(apple, 'default_enabled')),
      status: registryScalar(registryMember(apple, 'status')),
      availability_key: registryScalar(registryMember(apple, 'availability_key')),
    }));
  }
  return object({ schema: text('healthmd.metric_catalog'), schema_version: number(1),
    registry_version: number(1), metrics: list(selected) });
}

type PeriodComparison =
  | {
      readonly mode: 'page';
      readonly capability: NativeValidatedPeriodComparisonQueryCapability | undefined;
      readonly apps?: true;
    }
  | { readonly mode: 'cancellation'; readonly owner: PendingComparisonOwner;
      readonly trigger: 'notification' | 'eof' | 'ping_then_notification' };

/** One session owns one native operation. The result settles only after the native owner terminates. */
export interface NativeCancellablePeriodComparisonCapability {
  readonly schema: 'healthmd.native_cancellable_period_comparison_query';
  readonly schemaVersion: 1;
  runPendingComparison(queryJsonUtf8: Uint8Array): Promise<void>;
  cancelAndClosePendingComparison(): Promise<unknown>;
}

function boundCancellationPort(capability: NativeCancellablePeriodComparisonCapability) {
  try {
    const fields = dataFields(capability, ['schema', 'schemaVersion', 'runPendingComparison', 'cancelAndClosePendingComparison']);
    const run = fields.runPendingComparison;
    const cancelAndClose = fields.cancelAndClosePendingComparison;
    if (!Object.isFrozen(capability) || fields.schema !== 'healthmd.native_cancellable_period_comparison_query' ||
        fields.schemaVersion !== 1 || typeof run !== 'function' || typeof cancelAndClose !== 'function') {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    return {
      run: (query: Uint8Array): unknown => Reflect.apply(run, capability, [query]),
      cancelAndClose: (): unknown => Reflect.apply(cancelAndClose, capability, []),
    };
  } catch {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
}

function requireCancellationAcknowledgement(value: unknown): void {
  const fields = dataFields(value, ['schema', 'schemaVersion', 'outcome', 'peerClosed']);
  if (!Object.isFrozen(value) || fields.schema !== 'healthmd.native_period_comparison_cancellation_ack' ||
      fields.schemaVersion !== 1 || fields.outcome !== 'cancelled' || fields.peerClosed !== true) {
    throw new PrivateLocalDirectCapabilitiesScope();
  }
}

class PendingComparisonOwner {
  readonly #port: ReturnType<typeof boundCancellationPort>;
  readonly #waiters = new AgentDataQueryWaiters();
  #qualifiedCancellation = false;

  constructor(capability: NativeCancellablePeriodComparisonCapability) {
    this.#port = boundCancellationPort(capability);
  }

  start(query: Uint8Array, publishCancellation: () => Promise<void>): void {
    const opened = this.#waiters.start('6', async signal => {
      let completion: Promise<unknown> | undefined;
      try {
        completion = Promise.resolve(this.#port.run(query));
        const requested = await Promise.race([completion.then(() => false), signal.whenRequested.then(() => true)]);
        if (!requested) throw new PrivateLocalDirectCapabilitiesScope();
        requireCancellationAcknowledgement(await this.#port.cancelAndClose());
        if ((await completion) !== undefined || !this.#qualifiedCancellation) throw new PrivateLocalDirectCapabilitiesScope();
        await publishCancellation();
      } catch {
        throw new PrivateLocalDirectCapabilitiesScope();
      } finally {
        // Retain the native operation through failed acknowledgement, output and disposal.
        await completion?.catch(() => {});
      }
    });
    if (opened !== 'started') throw new PrivateLocalDirectCapabilitiesScope();
  }

  get pendingBeforeCancellation(): boolean {
    return this.#waiters.occupied === 1 && !this.#qualifiedCancellation;
  }

  requestCancellation(): void {
    if (this.#waiters.cancel('6')) this.#qualifiedCancellation = true;
  }

  close(): Promise<void> {
    return this.#waiters.close();
  }
}

/** Serves one private LocalDirect period comparison over the existing no-UI stdio frames. */
export async function serveSyntheticLocalDirectPeriodComparison(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  capability?: NativeValidatedPeriodComparisonQueryCapability,
): Promise<void> {
  if (arguments.length !== 3 && arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  await serveLocalDirect(callerReadScope(marker, 'local_direct_mcp_period_comparison'), input, writeLine, { mode: 'page', capability });
}

/** Serves the fixed Apps-negotiated period comparison through the validated native page port. */
export async function serveSyntheticLocalDirectAppsPeriodComparison(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  capability?: NativeValidatedPeriodComparisonQueryCapability,
): Promise<void> {
  if (arguments.length !== 3 && arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  const hasRead = callerReadScope(marker, 'local_direct_mcp_apps_period_comparison');
  await serveLocalDirect(hasRead, input, writeLine, { mode: 'page', capability, apps: true });
}

/** Qualifies only the one explicit cancellation, with a host-owned native close acknowledgement. */
export async function serveSyntheticLocalDirectPeriodComparisonCancellation(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  capability: NativeCancellablePeriodComparisonCapability,
): Promise<void> {
  if (arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  const hasRead = callerReadScope(marker, 'local_direct_mcp_period_comparison_cancellation');
  const owner = new PendingComparisonOwner(capability);
  await serveLocalDirect(hasRead, input, writeLine, { mode: 'cancellation', owner, trigger: 'notification' });
}

/** One fixed ping admitted by the host while its authenticated comparison is held. */
export async function serveSyntheticLocalDirectPeriodComparisonPingPending(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  capability: NativeCancellablePeriodComparisonCapability,
): Promise<void> {
  if (arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  const hasRead = callerReadScope(marker, 'local_direct_mcp_period_comparison_ping_pending');
  const owner = new PendingComparisonOwner(capability);
  await serveLocalDirect(hasRead, input, writeLine, { mode: 'cancellation', owner, trigger: 'ping_then_notification' });
}

/** Qualifies only clean stdin EOF while the private native comparison is pending. */
export async function serveSyntheticLocalDirectPeriodComparisonEof(
  marker: unknown,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  capability: NativeCancellablePeriodComparisonCapability,
): Promise<void> {
  if (arguments.length !== 4) throw new PrivateLocalDirectCapabilitiesScope();
  const hasRead = callerReadScope(marker, 'local_direct_mcp_period_comparison_eof');
  const owner = new PendingComparisonOwner(capability);
  await serveLocalDirect(hasRead, input, writeLine, { mode: 'cancellation', owner, trigger: 'eof' });
}

type MetadataOperation = Readonly<{ kind: 'metrics' }> |
  Readonly<{ kind: 'doctor'; port: NativeBoundAndroidV2IdleStatusPort }>;

async function serveLocalDirect(
  hasRead: boolean,
  input: AsyncIterable<Uint8Array>,
  writeLine: (line: string) => Promise<void>,
  scenario?: PeriodComparison | 'apps_metadata' | 'apps_resource' | 'apps_tools_list' |
    'read_only_apps_tools_list' | 'read_only_apps_resources' | 'read_only_discovery',
  metadata?: MetadataOperation,
): Promise<void> {
  let doctorRead = false;
  const readOnlyCatalog = scenario === 'read_only_apps_tools_list';
  const readOnlyResources = scenario === 'read_only_apps_resources';
  const readOnlyDiscovery = scenario === 'read_only_discovery';
  const appsMetadata = typeof scenario === 'string';
  const comparison = typeof scenario === 'object' ? scenario : undefined;
  const appsComparison = comparison?.mode === 'page' && comparison.apps === true;
  const appsScenario = appsMetadata || appsComparison;
  const heldPing = comparison?.mode === 'cancellation' && comparison.trigger === 'ping_then_notification'
    ? comparison.owner : undefined;
  let pingFlushed = false;
  let appsNegotiated = false;
  let initialized = false;
  let ready = false;
  const used = new Set<string>();

  async function respond(id: JsonValue, result: Record<string, JsonValue>) {
    await writeLine(await canonicalText(object({ id, jsonrpc: text('2.0'), ...result })) + '\n');
  }

  function error(id: JsonValue, code: number, message: string) {
    return respond(id, { error: object({ code: number(code), message: text(message) }) });
  }

  const pumping = pumpIncumbentAgentDataFrames(input, async frame => {
    const decoded = decodeUtf8(frame);
    const requestBytes = decoded === undefined ? undefined : encodeUtf8(trimIncumbentStdioText(decoded));
    if (requestBytes?.length === 0) return;
    const parsed = requestBytes === undefined ? undefined :
      await losslessJson.parse(requestBytes, { maximumBytes: 8_192, yieldToHost: async () => {} });
    if (!parsed?.ok) return error(nil, -32700, 'Parse error');
    const request = parsed.value;
    const method = string(member(request, 'method'));
    const id = member(request, 'id');
    if (string(member(request, 'jsonrpc')) !== '2.0' || method === undefined) {
      return error(id ?? nil, -32600, 'Invalid request');
    }
    const params = member(request, 'params');
    if (heldPing && (method === 'ping' || (id?.kind === 'number' && id.lexeme === '7'))) {
      if (!ready || used.size !== 6 || !used.has('6') || !heldPing.pendingBeforeCancellation || pingFlushed ||
          method !== 'ping' || id?.kind !== 'number' || id.lexeme !== '7' ||
          !objectFields(request, ['id', 'jsonrpc', 'method', 'params']) || !objectFields(params, [])) {
        throw new PrivateLocalDirectCapabilitiesScope();
      }
      await respond(id, { result: object({}) });
      pingFlushed = true;
      return;
    }
    if (heldPing && method === 'notifications/cancelled') {
      const target = member(params, 'requestId');
      if (!pingFlushed || !heldPing.pendingBeforeCancellation || target?.kind !== 'number' || target.lexeme !== '6' ||
          !objectFields(request, ['jsonrpc', 'method', 'params']) || !objectFields(params, ['requestId'])) {
        throw new PrivateLocalDirectCapabilitiesScope();
      }
    }
    if (comparison?.mode === 'cancellation' && comparison.trigger === 'eof' && method === 'notifications/cancelled') {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    if (id === undefined) {
      if (appsScenario && (!initialized || ready || method !== 'notifications/initialized' || !empty(params) ||
          !objectFields(request, ['jsonrpc', 'method', 'params']))) {
        throw new PrivateLocalDirectCapabilitiesScope();
      }
      if (initialized && method === 'notifications/initialized' && empty(params)) ready = true;
      if (comparison?.mode === 'cancellation' && method === 'notifications/cancelled' &&
          objectFields(request, ['jsonrpc', 'method', 'params']) && objectFields(params, ['requestId'])) {
        const target = member(params, 'requestId');
        if (target?.kind === 'number' && target.lexeme === '6') comparison.owner.requestCancellation();
      }
      return;
    }
    if (id.kind !== 'number') throw new PrivateLocalDirectCapabilitiesScope();
    const validId = appsMetadata
      ? id.lexeme === '1' || id.lexeme === '2'
      : /^[1-5]$/.test(id.lexeme) || (comparison !== undefined && id.lexeme === '6');
    if (!validId) {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    if (used.has(id.lexeme)) return error(id, -32600, 'Duplicate request identifier');
    if (appsComparison && id.lexeme !== String(used.size + 1)) {
      throw new PrivateLocalDirectCapabilitiesScope();
    }
    used.add(id.lexeme);
    if (method === 'initialize') {
      const requested = member(params, 'capabilities');
      const client = member(params, 'clientInfo');
      appsNegotiated = appsScenario && requestedAppsCapability(requested);
      if (initialized || string(member(params, 'protocolVersion')) !== version ||
          ((appsComparison || !empty(requested)) && !appsNegotiated) ||
          ((comparison || appsScenario) && (id.lexeme !== '1' ||
            !objectFields(request, ['id', 'jsonrpc', 'method', 'params']) ||
            !objectFields(params, ['capabilities', 'clientInfo', 'protocolVersion']))) ||
          (appsScenario && (!objectFields(client, ['name', 'version']) ||
            string(member(client, 'name')) !== 'healthmd-c1-capability-oracle' || string(member(client, 'version')) !== '1'))) {
        throw new PrivateLocalDirectCapabilitiesScope();
      }
      initialized = true;
      const guidance = readOnlyCatalog || readOnlyResources || readOnlyDiscovery ? localReadOnlyInstructions : instructions;
      return respond(id, { result: initializeResult(version, guidance, appsNegotiated) });
    }
    if (!ready) throw new PrivateLocalDirectCapabilitiesScope();
    if (scenario === 'apps_tools_list' || readOnlyCatalog) {
      if (method !== 'tools/list') return error(id, -32601, 'Method not found');
      if (!objectFields(request, ['id', 'jsonrpc', 'method'])) return error(id, -32602, 'Invalid tool list arguments');
      const profile = readOnlyCatalog ? 'local_read_only' : 'local_direct';
      return respond(id, { result: object({ tools: await stdioTools(profile, appsNegotiated) }) });
    }
    if (scenario === 'apps_resource' || (readOnlyResources && method === 'resources/read')) {
      if (method !== 'resources/read' || !appsNegotiated) return error(id, -32601, 'Method not found');
      if (!objectFields(request, ['id', 'jsonrpc', 'method', 'params']) || !objectFields(params, ['uri'])) {
        return error(id, -32602, 'Invalid resource read arguments');
      }
      const uri = string(member(params, 'uri'));
      if (uri !== queryVisualizationUri && (uri !== pairingQrUri || readOnlyResources)) {
        return error(id, -32601, 'Unknown resource URI');
      }
      const html = uri === pairingQrUri ? localDirectPairingQrHtml : localDirectQueryVisualizationHtml;
      return respond(id, { result: resourceResult(uri, html) });
    }
    if (scenario === 'apps_metadata' || readOnlyResources) {
      if (method !== 'resources/list' || !appsNegotiated) return error(id, -32601, 'Method not found');
      if (!objectFields(request, ['id', 'jsonrpc', 'method'])) return error(id, -32602, 'Invalid resource list arguments');
      const resources = readOnlyResources ? localReadOnlyResources : localDirectResources;
      return respond(id, { result: object({ resources }) });
    }
    if (method !== 'tools/call') return error(id, -32601, 'Method not found');
    if (comparison && id.lexeme === '6') {
      if (string(member(params, 'name')) !== 'healthmd_compare_periods' ||
          (comparison.mode === 'page' && comparison.capability === undefined)) {
        return error(id, -32602, 'Unknown tool');
      }
      if (!hasRead) return error(id, -32003, 'The caller lacks the required Health.md read scope.');
      const argumentsValue = member(params, 'arguments');
      if (!objectFields(request, ['id', 'jsonrpc', 'method', 'params']) ||
          !objectFields(params, ['name', 'arguments']) || argumentsValue?.kind !== 'object') {
        return error(id, -32602, 'Invalid tool arguments');
      }
      if (comparison.mode === 'cancellation') {
        let query: Uint8Array;
        try {
          query = await normalizePrivatePeriodComparisonArguments(argumentsValue);
        } catch {
          return error(id, -32602, 'Invalid tool arguments');
        }
        comparison.owner.start(query, async () => {
          const cancellation = await canonicalText(object({
            error: text('healthmd_request_cancelled'),
            message: text('The transient health query waiter was cancelled.'),
            operation_outcome: text('cancelled'),
            status: text('cancelled'),
          }));
          await respond(id, { result: object({
            content: list([object({ text: text(cancellation), type: text('text') })]),
            isError: bool(true),
          }) });
        });
        return;
      }
      let result: JsonValue;
      try {
        const bytes = encodeUtf8(await canonicalText(argumentsValue));
        if (!bytes) return error(id, -32602, 'Invalid tool arguments');
        const page = await readPrivatePeriodComparisonPage(bytes, comparison.capability!);
        const assessment = member(member(page, 'metadata'), 'history_assessment');
        const assessmentVersion = member(assessment, 'schema_version');
        if (string(member(assessment, 'schema')) !== 'healthmd.history_assessment' ||
            assessmentVersion?.kind !== 'number' || assessmentVersion.lexeme !== '1') {
          return error(id, -32603, 'Internal error');
        }
        result = await presentQueryToolResult(page, { isError: false, apps: appsComparison });
      } catch {
        return error(id, -32603, 'Internal error');
      }
      return respond(id, { result });
    }
    const tool = string(member(params, 'name'));
    const metadataKind = readOnlyDiscovery && tool === 'healthmd_metrics' ? 'metrics' : metadata?.kind;
    let expectedTool = 'healthmd_capabilities';
    if (metadataKind === 'metrics') expectedTool = 'healthmd_metrics';
    else if (metadataKind === 'doctor') expectedTool = 'healthmd_doctor';
    if (metadata !== undefined && tool !== expectedTool && directCatalog.some(declaration => declaration.name === tool)) {
      throw new PrivateLocalDirectCapabilitiesScope(); // Other legitimate operations remain outside this private factory.
    }
    if (tool !== expectedTool) return error(id, -32602, 'Unknown tool');
    if (!hasRead) return error(id, -32003, 'The caller lacks the required Health.md read scope.');
    if (!empty(member(params, 'arguments') ?? object({}))) return error(id, -32602, 'Invalid tool arguments');
    let value = readOnlyDiscovery ? readOnlyCapabilities : capabilities;
    switch (metadataKind) {
      case 'metrics':
        value = await localDirectMetrics();
        break;
      case 'doctor':
        if (doctorRead || metadata?.kind !== 'doctor') throw new PrivateLocalDirectCapabilitiesScope();
        doctorRead = true;
        // Reflect on the native port only after initialization, read scope and empty arguments.
        value = await localDirectDoctor(metadata.port);
        break;
    }
    return respond(id, { result: await textToolResult(value) });
  });

  if (comparison?.mode !== 'cancellation') return pumping;
  try {
    await pumping;
    if (comparison.trigger === 'eof') comparison.owner.requestCancellation();
  } finally {
    await comparison.owner.close();
  }
}
