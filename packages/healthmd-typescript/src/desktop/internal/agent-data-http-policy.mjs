import { isIP } from 'node:net';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';

export const agentDataHttpBodyLimit = 2_097_152;
const protocols = ['2025-06-18', '2025-11-25'];
const nullValue = { kind: 'null' };
const empty = (status, headers = {}) => ({ kind: 'reply', status, headers: { 'cache-control': 'no-store', ...headers } });
const stringify = value => ({ kind: 'string', value });
const object = fields => ({ kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })) });
const statusError = (status, id, code, message, data) => ({
  ...empty(status, { 'content-type': 'application/json' }),
  value: object({ jsonrpc: stringify('2.0'), id: id ?? nullValue,
    error: object({ code: { kind: 'number', lexeme: String(code) }, message: stringify(message), ...(data ? { data } : {}) }) }),
});
const protocolError = () => statusError(400, nullValue, -32600, 'Unsupported MCP protocol version',
  object({ supported: { kind: 'array', items: protocols.map(stringify) } }));

export function parseHttpAuthority(input) {
  if (typeof input !== 'string') return;
  const part = /^(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9._-]+)(?::([0-9]+))?$/u.exec(input);
  if (!part || (part[2] !== undefined && Number(part[2]) > 65_535)) return;
  const raw = part[1].toLowerCase();
  const ip = raw.startsWith('[') ? raw.slice(1, -1) : raw;
  const family = isIP(ip);
  if (raw.startsWith('[') && family !== 6) return;
  const loopback = ip === 'localhost' || (family === 4 && ip.startsWith('127.')) ||
    (family === 6 && new URL('http://' + raw).hostname === '[::1]');
  return { raw, ip, family, loopback, port: part[2] === undefined ? undefined : Number(part[2]) };
}

function originAuthority(input) {
  const value = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]+)[^#]*$/u.exec(input)?.[1];
  const parsed = parseHttpAuthority(value);
  // The incumbent validates the URI host with its brackets still present.
  return parsed?.family === 6 ? undefined : parsed;
}

/** Only a numeric loopback interface may own the unauthenticated listener. */
export function agentDataHttpPolicy(bind = '127.0.0.1:8787', hosts = [], origins = []) {
  const address = parseHttpAuthority(bind);
  if (!address?.family || address.port === undefined) throw Error('invalid Streamable HTTP bind address');
  if (!address.loopback) throw Error('Streamable HTTP must bind to loopback; terminate TLS in a co-resident reverse proxy');
  const allowed = [...new Set(hosts.length ? hosts : ['localhost', '127.0.0.1', '[::1]', address.ip])].map(parseHttpAuthority);
  const allowedOrigins = new Set(origins);
  if (allowed.some(host => !host?.loopback) || [...allowedOrigins].some(origin => !originAuthority(origin)?.loopback)) {
    throw Error('unauthenticated Streamable HTTP accepts only loopback Host and Origin values');
  }
  return Object.freeze({ host: address.ip, port: address.port,
    admits(headers) {
      const host = parseHttpAuthority(headers.host);
      const origin = headers.origin;
      return !!host && allowed.some(value => value.raw === host.raw && (value.port === undefined || value.port === host.port)) &&
        (origin === undefined || allowedOrigins.has(origin));
    },
  });
}

/** Apply route and transport header checks before reading or decoding a body. */
export function admitAgentDataHttpHead(policy, { path, method, headers }) {
  const route = path.split('?', 1)[0];
  if (!policy.admits(headers)) return empty(403);
  if (route !== '/mcp' && route !== '/healthz') return { kind: 'reply', status: 404, headers: {} };
  if (route === '/healthz') {
    if (method !== 'GET' && method !== 'HEAD') return { kind: 'reply', status: 405, headers: { allow: 'GET,HEAD' } };
    return { kind: 'reply', status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: method === 'GET' ? 'ok' : '' };
  }
  const sessionId = headers['mcp-session-id'];
  const version = headers['mcp-protocol-version'];
  if ((sessionId !== undefined && version === undefined) || (version !== undefined && !protocols.includes(version))) {
    return protocolError();
  }
  if (method !== 'POST' && method !== 'DELETE') return empty(405, { allow: 'POST, DELETE' });
  return { kind: method === 'POST' ? 'post' : 'delete', sessionId, version };
}

const validSession = value => typeof value === 'string' && /^[!-~]{1,128}$/u.test(value);

function media(headers) {
  const accept = headers.accept?.split(',').map(item => item.split(';', 1)[0].trim()) ?? [];
  if (!accept.includes('*/*') && !(accept.includes('application/json') && accept.includes('text/event-stream'))) {
    return empty(406);
  }
  if (headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return empty(415);
}

const field = (value, name) => value?.kind === 'object' ? value.entries.findLast(item => item.key === name)?.value : undefined;
const string = value => value?.kind === 'string' ? value.value : undefined;

export function streamableHttpRequestKey(id) {
  if (id.kind === 'string') {
    const key = JSON.stringify(id.value);
    if (Buffer.byteLength(key) <= 128) return key;
  }
  if (id.kind === 'number') {
    const number = exactScalars.parseSerdeNumber(id.lexeme);
    if (number && number.representation !== 'binary64' && exactScalars.parseI64(number.decimal) !== undefined) {
      return number.decimal;
    }
  }
}

/** Decode the admitted bounded request. The caller owns lookup, cancellation and query dispatch. */
export async function prepareAgentDataHttpRequest(head, headers, body, sessionVersion) {
  if (head.kind === 'reply') return head;
  const { sessionId, version } = head;
  const lookup = () => typeof sessionVersion === 'function' ? sessionVersion() : sessionVersion;
  if (head.kind === 'delete') {
    if (!validSession(sessionId)) return empty(400);
    const current = lookup();
    if (current === undefined) return empty(404);
    return version === current ? { kind: 'delete', sessionId } : protocolError();
  }
  if (body.length > agentDataHttpBodyLimit) return empty(413);
  const badMedia = media(headers);
  if (badMedia) return badMedia;
  if (sessionId !== undefined && !validSession(sessionId)) return empty(400);
  const current = sessionId === undefined ? undefined : lookup();
  if (sessionId !== undefined && current === undefined) return empty(404);
  const parsed = await losslessJson.parse(body, { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
  if (!parsed.ok) return statusError(200, nullValue, -32700, 'Parse error');
  const value = parsed.value;
  const id = field(value, 'id');
  if (string(field(value, 'jsonrpc')) !== '2.0') return statusError(200, id, -32600, 'Invalid request');
  const method = string(field(value, 'method'));
  if (method === undefined) {
    const containsResult = field(value, 'result') !== undefined;
    const containsError = field(value, 'error') !== undefined;
    if (id !== undefined && containsResult !== containsError &&
        value.entries.every(({ key }) => ['jsonrpc','id','result','error'].includes(key))) return empty(202);
    return statusError(200, id, -32600, 'Invalid request');
  }
  if (sessionId === undefined) {
    if (method !== 'initialize' || id === undefined) return empty(400);
    const requested = string(field(field(value, 'params'), 'protocolVersion'));
    if (requested === undefined) return statusError(200, id, -32602, 'Invalid parameters');
    const negotiated = protocols.includes(requested) ? requested : protocols[1];
    if (version !== undefined && version !== negotiated) return protocolError();
    const params = field(value, 'params');
    const replacement = object({ protocolVersion: stringify(negotiated) }).entries[0];
    return { kind: 'initialize', id, version: negotiated, value: {
      kind: 'object', entries: [...value.entries, { key: 'params', value: {
        kind: 'object', entries: [...params.entries, replacement] } }],
    } };
  }
  if (version !== current) return protocolError();
  if (method === 'initialize') return statusError(200, id, -32600, 'Invalid request');
  if (id === undefined) {
    const requestId = method === 'notifications/cancelled' ? field(field(value, 'params'), 'requestId') : undefined;
    const key = requestId === undefined ? undefined : streamableHttpRequestKey(requestId);
    return key === undefined ? empty(202) : { kind: 'cancel', sessionId, key };
  }
  const key = streamableHttpRequestKey(id);
  return key === undefined ? statusError(200, id, -32600, 'Invalid request') :
    { kind: 'request', sessionId, id, key, body };
}
