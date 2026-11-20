import { directCatalog } from '../generated/direct-catalog.js';
import { localDirectQueryVisualizationHtml } from '../generated/localdirect-query-visualization.js';
import { dataFields } from './internal/native-query.js';
import {
  bindPrivateHttpAppsChartBackend, bindPrivateHttpChartBackend, bindPrivateHttpRasterChartBackend,
  privateAppsChartRequestBody, privateChartRequestBody,
  type PrivateHttpChartBackend, type PrivateHttpChartChecksum, type PrivateHttpChartPageBackend,
} from './private-streamable-http-chart.js';

const protocol = '2025-11-25';
const promiseThen = Promise.prototype.then;
const ttlMilliseconds = 600_000;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const initializeBody = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"healthmd-fixture","version":"1"}}}';
const initializedBody = '{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}';
const appsExtension = 'io.modelcontextprotocol/ui';
const appsMimeType = 'text/html;profile=mcp-app';
const visualizationUri = 'ui://healthmd/query-visualization-v1';
const appsInitializeBody = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"extensions":{"${appsExtension}":{"mimeTypes":["${appsMimeType}"]}}},"clientInfo":{"name":"healthmd-fixture","version":"1"}}}`;
const visualizationBody = `{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"${visualizationUri}"}}`;
const toolsBody = '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}';
const readinessBody = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"healthmd_status","arguments":{}}}';
const deniedOrigin = 'https://browser.example.invalid';
const instructions = 'Use this remote read-only Health.md surface for readiness and typed queries only. Pairing and file-export tools are unavailable; the server operator must pair its iPhone source outside MCP. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Every query is live; there is no synchronized health-data corpus or fallback.';

const localOnly = new Set([
  'healthmd_pairing_start', 'healthmd_pairing_status', 'healthmd_export_files', 'healthmd_export_raw',
  'healthmd_raw_artifact_read', 'healthmd_export_job_status', 'healthmd_export_job_resume', 'healthmd_export_job_cancel',
]);
const remoteDescriptions = new Map([
  ['healthmd_doctor', 'Diagnose paired foreground iPhone query readiness. If unpaired, ask the server operator to pair its source outside MCP; pairing and export jobs are unavailable in this read-only surface.'],
  ['healthmd_capabilities', 'List read-only direct-query, evidence, visualization, and pagination capabilities. This surface exposes no pairing or export jobs.'],
]);
const remoteTools = directCatalog.filter(tool => !localOnly.has(tool.name)).map(tool => {
  const description = remoteDescriptions.get(tool.name);
  return description === undefined ? tool : { ...tool, description };
});
const toolsResponse = JSON.stringify({ id: 2, jsonrpc: '2.0', result: { tools: remoteTools } });

export interface PrivateHttpMetadataAuthority {
  nowMonotonicMilliseconds(): number;
  allocateSessionId(): string;
}

export interface PrivateHttpReadinessBackend {
  readReadiness(): Readonly<{ ready: true }>;
}

export interface PrivateHttpMetadataRequest {
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly origin: string | null;
  readonly accept: string;
  readonly contentType: string;
  readonly sessionId: string | null;
  readonly protocolVersion: string | null;
  readonly body: string;
}

export interface PrivateHttpMetadataResponse {
  readonly status: 200 | 202 | 403 | 404;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
}

function response(status: PrivateHttpMetadataResponse['status'], body = '', sessionId?: string): PrivateHttpMetadataResponse {
  const headers: [string, string][] = [];
  if (body !== '') headers.push(['content-type', 'application/json']);
  headers.push(['cache-control', 'no-store']);
  if (sessionId !== undefined) headers.push(['mcp-session-id', sessionId]);
  return { status, headers, body };
}

interface Session {
  id: string;
  state: 'awaiting_initialized' | 'ready' | 'resource_read' | 'completed';
  lastSeen: number;
}

export function createPrivateHttpMetadataSession(authority: PrivateHttpMetadataAuthority) {
  return createPrivateHttpSession(authority);
}

export function createPrivateHttpReadinessSession(
  authority: PrivateHttpMetadataAuthority,
  backend: PrivateHttpReadinessBackend,
) {
  const port = dataFields(backend, ['readReadiness']).readReadiness;
  if (!Object.isFrozen(backend) || typeof port !== 'function') {
    throw new Error('Private HTTP readiness backend unavailable.');
  }
  return createPrivateHttpSession(authority, {
    body: readinessBody,
    run: () => readinessResult(() => Reflect.apply(port, backend, [])),
  });
}

function readinessResult(readReadiness: () => unknown): PrivateHttpMetadataResponse | undefined {
  try {
    const result = readReadiness();
    if (result !== null && typeof result === 'object' && Object.getPrototypeOf(result) === Promise.prototype &&
        !Object.hasOwn(result, 'constructor')) {
      // Refuse an accidentally asynchronous same-realm port while owning its rejection.
      Reflect.apply(promiseThen, result, [undefined, () => undefined]);
      return undefined;
    }
    const fields = dataFields(result, ['ready']);
    if (fields.ready !== true) return undefined;
    return response(200, JSON.stringify({ id: 2, jsonrpc: '2.0', result: {
      content: [{ text: JSON.stringify({ ready: fields.ready }), type: 'text' }],
      isError: false,
    } }));
  } catch {
    return undefined;
  }
}

export function createPrivateHttpChartSession(authority: PrivateHttpMetadataAuthority, backend: PrivateHttpChartBackend) {
  return createBoundChartSession(authority, bindPrivateHttpChartBackend(backend));
}

export function createPrivateHttpRasterChartSession(
  authority: PrivateHttpMetadataAuthority,
  backend: PrivateHttpChartPageBackend,
  checksum: PrivateHttpChartChecksum,
) {
  return createBoundChartSession(authority, bindPrivateHttpRasterChartBackend(backend, checksum));
}

export function createPrivateHttpAppsChartSession(
  authority: PrivateHttpMetadataAuthority,
  backend: PrivateHttpChartPageBackend,
) {
  return createBoundChartSession(authority, bindPrivateHttpAppsChartBackend(backend), true);
}

function createBoundChartSession(
  authority: PrivateHttpMetadataAuthority,
  render: () => Promise<string | undefined>,
  apps = false,
) {
  return createPrivateHttpSession(authority, {
    body: apps ? privateAppsChartRequestBody : privateChartRequestBody,
    apps,
    async run() {
      const body = await render();
      return body === undefined ? undefined : response(200, body);
    },
  });
}

function visualizationResult(): PrivateHttpMetadataResponse {
  return response(200, JSON.stringify({ id: 2, jsonrpc: '2.0', result: {
    contents: [{
      _meta: { ui: { csp: {
        baseUriDomains: [], connectDomains: [], frameDomains: [], resourceDomains: [],
      }, prefersBorder: true } },
      mimeType: appsMimeType,
      text: localDirectQueryVisualizationHtml,
      uri: visualizationUri,
    }],
  } }));
}

function createPrivateHttpSession<Result = never>(
  authority: PrivateHttpMetadataAuthority,
  terminal?: Readonly<{ body: string; apps?: boolean; run(): Result }>,
) {
  const functions = dataFields(authority, ['nowMonotonicMilliseconds', 'allocateSessionId']);
  const rawClock = functions.nowMonotonicMilliseconds;
  const allocate = functions.allocateSessionId;
  if (!Object.isFrozen(authority) || typeof rawClock !== 'function' || typeof allocate !== 'function') {
    throw new Error('Private HTTP metadata authority unavailable.');
  }

  let session: Session | undefined;
  let allocated = false;
  let watermark = 0;
  function now(): number | undefined {
    const value: unknown = Reflect.apply(rawClock as () => unknown, authority, []);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < watermark) return undefined;
    watermark = value;
    return value;
  }

  const apps = terminal?.apps === true;
  // The caller supplies clocks, session allocation and the selected private operation.
  return (input: PrivateHttpMetadataRequest): PrivateHttpMetadataResponse | Result | undefined => {
    const request = dataFields(input, ['method', 'path', 'host', 'origin', 'accept', 'contentType',
      'sessionId', 'protocolVersion', 'body']);
    if (request.method !== 'POST' || request.path !== '/mcp' || request.host !== 'localhost') return undefined;
    if (request.origin === deniedOrigin) return response(403);
    if (request.origin !== null || request.accept !== 'application/json, text/event-stream' ||
        request.contentType !== 'application/json') return undefined;

    if (request.body === (apps ? appsInitializeBody : initializeBody) &&
        request.sessionId === null && request.protocolVersion === null && !allocated) {
      const timestamp = now();
      if (timestamp === undefined) return undefined;
      const id: unknown = Reflect.apply(allocate, authority, []);
      if (typeof id !== 'string' || id.length !== 36 || !uuidV4.test(id)) return undefined;
      allocated = true;
      session = { id, state: 'awaiting_initialized', lastSeen: timestamp };
      const body = JSON.stringify({ id: 1, jsonrpc: '2.0', result: {
        capabilities: apps ? {
          extensions: { [appsExtension]: { mimeTypes: [appsMimeType] } },
          resources: { listChanged: false, subscribe: false },
          tools: { listChanged: false },
        } : { tools: { listChanged: false } },
        instructions,
        protocolVersion: protocol,
        serverInfo: { name: 'healthmd-mcp', version: '0.1.0-alpha.7' },
      } });
      return response(200, body, id);
    }

    const selected = terminal !== undefined && request.body === terminal.body ? terminal : undefined;
    const metadata = apps ? request.body === visualizationBody : request.body === toolsBody;
    if ((request.body !== initializedBody && !metadata && !selected) ||
        typeof request.sessionId !== 'string' || request.sessionId.length !== 36 ||
        !uuidV4.test(request.sessionId) || request.protocolVersion !== protocol) return undefined;
    const timestamp = now();
    if (timestamp === undefined) return undefined;
    if (session && timestamp - session.lastSeen > ttlMilliseconds) session = undefined;
    if (!session || session.id !== request.sessionId) return response(404);
    if (session.state === 'awaiting_initialized' && request.body === initializedBody) {
      session.state = 'ready';
      session.lastSeen = timestamp;
      return response(202);
    }
    if (apps && session.state === 'ready' && metadata) {
      session.state = 'resource_read';
      session.lastSeen = timestamp;
      return visualizationResult();
    }
    const ready = apps ? session.state === 'resource_read' && selected : session.state === 'ready' && (metadata || selected);
    if (ready) {
      session.state = 'completed';
      session.lastSeen = timestamp;
      if (selected) return selected.run();
      return response(200, toolsResponse);
    }
    return undefined;
  };
}
