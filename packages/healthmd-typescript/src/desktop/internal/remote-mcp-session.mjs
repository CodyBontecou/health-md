import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { localDirectQueryVisualizationHtml } from '../../generated/localdirect-query-visualization.js';
import { remoteInstructions, remoteTools } from './remote-mcp-catalog.js';
import { agentDataHttpBodyLimit, streamableHttpRequestKey } from './agent-data-http-policy.mjs';
import { encodeStreamableHttpValue } from './agent-data-http-listener.mjs';

const extension = 'io.modelcontextprotocol/ui';
const mimeType = 'text/html;profile=mcp-app';
const uri = 'ui://healthmd/query-visualization-v1';
const metadata = { ui: { csp: { baseUriDomains: [], connectDomains: [], frameDomains: [], resourceDomains: [] },
  prefersBorder: true } };
const tools = new Set(remoteTools.map(tool => tool.name));
const metadataTools = new Set(['healthmd_status','healthmd_doctor','healthmd_capabilities','healthmd_metrics']);
const appsTools = remoteTools.map(tool => metadataTools.has(tool.name) ? tool : {
  ...tool, _meta: { ...tool._meta, ui: { resourceUri: uri, visibility: ['model'] } },
});
const resource = { uri, mimeType, _meta: metadata };
const declaration = { ...resource, name: 'Health.md query visualization',
  description: 'Interactive factual health charts, coverage, evidence, limitations, and export receipts when supported by the active Health.md data source.' };
const nullValue = { kind: 'null' };
const field = (value, key) => value?.kind === 'object' ? value.entries.findLast(entry => entry.key === key)?.value : undefined;
const string = value => value?.kind === 'string' ? value.value : undefined;
const object = fields => ({ kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })) });
const text = value => ({ kind: 'string', value });
const encodeRpc = (id, payload) => encodeStreamableHttpValue(object({ id, jsonrpc: text('2.0'), ...payload }));
const rpcError = (id, code, message) => encodeRpc(id, { error: object({
  code: { kind: 'number', lexeme: String(code) }, message: text(message),
}) });
const ready = reply => ({ reply, done: Promise.resolve() });
const cancelledResult = { content: [{ type: 'text', text: JSON.stringify({
  error: 'healthmd_request_cancelled', message: 'The transient health query waiter was cancelled.',
  operation_outcome: 'cancelled', status: 'cancelled',
}) }], isError: true };

async function ast(value) {
  const parsed = await losslessJson.parse(Buffer.from(JSON.stringify(value)), { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
  if (!parsed.ok) throw Error();
  return parsed.value;
}

/** Remote metadata plus a closed port for the incumbent read-only operation owner. */
export function openRemoteMcpSession(readOnly, productVersion) {
  const used = new Set();
  let apps = false;
  async function success(id, result) { return encodeRpc(id, { result: await ast(result) }); }

  return {
    async dispatch(bytes, cancel, caller, sessionId) {
      const parsed = await losslessJson.parse(bytes, { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
      if (!parsed.ok) return ready(rpcError(nullValue, -32700, 'Parse error'));
      const id = field(parsed.value, 'id');
      const method = string(field(parsed.value, 'method'));
      if (id === undefined && method !== undefined) return ready(undefined);
      const key = id === undefined ? undefined : streamableHttpRequestKey(id);
      if (key === undefined || method === undefined) return ready(rpcError(id ?? nullValue, -32600, 'Invalid request'));
      if (used.has(key)) return ready(rpcError(id, -32600, 'Duplicate request identifier'));
      if (used.size >= 16384) return ready(rpcError(id, -32001, 'Session request limit exceeded'));
      used.add(key);
      const params = field(parsed.value, 'params');
      if (method === 'initialize') {
        const clientExtensions = field(field(params, 'capabilities'), 'extensions');
        const mimes = field(field(clientExtensions, extension), 'mimeTypes');
        apps = mimes?.kind === 'array' && mimes.items.some(item => string(item) === mimeType);
        const capabilities = { tools: { listChanged: false }, ...(apps ? {
          extensions: { [extension]: { mimeTypes: [mimeType] } },
          resources: { listChanged: false, subscribe: false },
        } : {}) };
        return ready(success(id, { capabilities, instructions: remoteInstructions,
          protocolVersion: string(field(params, 'protocolVersion')),
          serverInfo: { name: 'healthmd-mcp', version: productVersion } }));
      }
      if (method === 'ping') return ready(success(id, {}));
      if (method === 'tools/list') return ready(success(id, { tools: apps ? appsTools : remoteTools }));
      if (method === 'resources/list' && apps) return ready(success(id, { resources: [declaration] }));
      if (method === 'resources/read' && apps) {
        if (string(field(params, 'uri')) !== uri) return ready(rpcError(id, -32601, 'Unknown resource URI'));
        return ready(success(id, { contents: [{ ...resource, text: localDirectQueryVisualizationHtml }] }));
      }
      if (method !== 'tools/call') return ready(rpcError(id, -32601, 'Method not found'));
      const tool = string(field(params, 'name'));
      if (!tools.has(tool)) return ready(rpcError(id, -32602, 'Unknown tool'));
      if (!caller?.scopes.includes('healthmd:read')) {
        return ready(rpcError(id, -32003, 'The caller lacks the required Health.md read scope.'));
      }
      const args = field(params, 'arguments') ?? object({});
      if (metadataTools.has(tool) && (args.kind !== 'object' || args.entries.length)) {
        return ready(rpcError(id, -32602, 'Invalid tool arguments'));
      }
      const work = Promise.resolve().then(() => {
        if (!cancel.requested) return readOnly({ tool, args, caller, sessionId, apps, cancel });
      });
      const reply = Promise.race([work, cancel.whenRequested]).then(async result => {
        if (cancel.requested) return success(id, cancelledResult);
        if (result?.kind === 'invalid_arguments') return rpcError(id, -32602, 'Invalid tool arguments');
        if (result?.kind === 'response_limit') return rpcError(id, -32000, 'Response exceeds transport limit');
        if (result?.kind !== 'result') return rpcError(id, -32603, 'Internal error');
        try { return await encodeRpc(id, { result: result.value }); }
        catch (error) {
          if (error instanceof RangeError) return rpcError(id, -32000, 'Response exceeds transport limit');
          return rpcError(id, -32603, 'Internal error');
        }
      }, () => rpcError(id, -32603, 'Internal error'));
      return { reply, done: work.then(() => {}) };
    },
    async close() {},
  };
}
