import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { openAgentDataHttpRouter } from '../agent-data-catalog-conformance.js';
import { admitAgentDataHttpHead, agentDataHttpBodyLimit, prepareAgentDataHttpRequest } from './agent-data-http-policy.mjs';

const ttl = 600_000;
const timeout = 300_000;
const maximumSessions = 4096;
const maximumSessionsPerCaller = 64;
const maximumActiveRequestsPerSession = 128;
const empty = (status, headers = {}) => ({ status, headers: { 'cache-control': 'no-store', ...headers } });
const json = { 'content-type': 'application/json' };
const internal = Buffer.from('{"error":{"code":-32603,"message":"Internal error"},"id":null,"jsonrpc":"2.0"}');

export async function encodeStreamableHttpValue(value) {
  const bytes = [];
  let length = 0;
  await losslessJson.writeCanonical(value, { async write(chunk) {
    length += chunk.length;
    if (length > agentDataHttpBodyLimit) throw new RangeError('Response exceeds transport limit');
    bytes.push(Buffer.from(chunk));
  } }, yieldToHost);
  return Buffer.concat(bytes, length);
}

const object = fields => ({ kind: 'object', entries: Object.entries(fields).map(([key, value]) => ({ key, value })) });
const string = value => ({ kind: 'string', value });
const rpcError = async (id, code, message) => ({ ...empty(200, json), body: await encodeStreamableHttpValue(object({
  id, jsonrpc: string('2.0'), error: object({ code: { kind: 'number', lexeme: String(code) }, message: string(message) }),
})) });
const wireReply = async reply => reply.value === undefined ? reply :
  { ...reply, body: await encodeStreamableHttpValue(reply.value) };

function firstHeaders(raw) {
  const fields = Object.create(null);
  for (let at = 0; at < raw.length; at += 2) {
    const name = raw[at].toLowerCase();
    if (!Object.hasOwn(fields, name)) fields[name] = raw[at + 1];
  }
  return fields;
}

function readBody(request) {
  if (request.destroyed) return Promise.resolve(undefined);
  return new Promise(resolve => {
    const chunks = [];
    let length = 0;
    const finish = value => {
      request.off('data', append);
      request.off('end', end);
      chunks.length = 0;
      resolve(value);
    };
    const append = chunk => {
      length += chunk.length;
      if (length > agentDataHttpBodyLimit) {
        request.pause();
        finish(undefined);
      } else chunks.push(chunk);
    };
    const end = () => finish(Buffer.concat(chunks, length));
    request.on('data', append);
    request.once('end', end);
    request.once('error', () => finish(undefined));
    request.once('close', () => finish(undefined));
  });
}

function cancelPort(controller) {
  const { signal } = controller;
  const whenRequested = new Promise(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  return { get requested() { return signal.aborted; }, whenRequested };
}

/** Own one configured Agent Data backing and its private unauthenticated listener. */
export async function startAgentDataHttpListener(policy, backing, owner) {
  return startStreamableHttpListener(policy, {
    open: () => openAgentDataHttpRouter(owner.records, owner.sha256, owner.cursorMac, owner.productVersion, backing),
    close: () => owner.close(),
  });
}

/** Shared bounded HTTP sessions. The admitted route supplies the current caller. */
export async function startStreamableHttpListener(policy, application) {
  const sessions = new Map();
  const retired = new Set();
  const handling = new Set();
  let posts = 0;
  let closing = false;
  let closed;
  const now = () => performance.now();

  function retire(session) {
    if (!sessions.delete(session.id)) return;
    for (const active of session.active.values()) active.controller.abort();
    const work = Promise.allSettled([...session.active.values()].map(active => active.done))
      .then(() => session.router.close()).catch(() => {});
    retired.add(work);
    void work.then(() => retired.delete(work));
  }

  function liveSession(id) {
    const timestamp = now();
    for (const value of sessions.values()) {
      if (timestamp - value.seen > ttl) retire(value);
    }
    const session = sessions.get(id);
    if (session) session.seen = timestamp;
    return session;
  }

  function dispatch(router, bytes, controller, caller, sessionId) {
    const operation = router.dispatch(bytes, cancelPort(controller), caller, sessionId);
    const done = operation.then(work => work.done).catch(() => {});
    const reply = operation.then(work => work.reply).catch(() => internal);
    let timer;
    const elapsed = new Promise(resolve => {
      timer = setTimeout(() => { resolve(null); controller.abort(); }, timeout);
    });
    return { done, async result() {
      try { return await Promise.race([reply, elapsed]); }
      finally { clearTimeout(timer); }
    } };
  }

  async function respondMcp(request, headers, caller) {
    const head = admitAgentDataHttpHead(policy, { method: request.method, path: request.url, headers });
    if (head.kind === 'reply') return wireReply(head);
    const body = head.kind === 'post' ? await readBody(request) : Buffer.alloc(0);
    if (body === undefined) return empty(413, { connection: 'close' });
    if (closing || (head.kind === 'post' && posts >= 32)) return empty(503);
    if (head.kind === 'post') posts++;
    try {
      let existing;
      const action = await prepareAgentDataHttpRequest(head, headers, body, () => {
        existing = liveSession(head.sessionId);
        return existing?.version;
      });
      if (action.kind === 'reply') return wireReply(action);
      if (action.kind === 'initialize') {
        const router = await application.open();
        let adopted = false;
        try {
          const pending = dispatch(router, await encodeStreamableHttpValue(action.value), new AbortController(), caller);
          const reply = await pending.result();
          await pending.done;
          if (reply === null) return rpcError(action.id, -32000, 'Request timed out');
          if (reply === undefined) return empty(400);
          const result = JSON.parse(Buffer.from(reply).toString('utf8'));
          if (!Object.hasOwn(result, 'result')) return { ...empty(200, json), body: reply };
          liveSession();
          const key = application.callerKey?.(caller);
          if (closing || sessions.size >= maximumSessions ||
              [...sessions.values()].filter(session => session.key === key).length >= maximumSessionsPerCaller) return empty(503);
          const id = randomUUID();
          sessions.set(id, { id, key, version: action.version, seen: now(), router, active: new Map() });
          adopted = true;
          return { ...empty(200, { ...json, 'mcp-session-id': id }), body: reply };
        } finally {
          if (!adopted) await router.close();
        }
      }
      if (sessions.get(action.sessionId) !== existing || !existing) return empty(404);
      if (action.kind === 'delete') {
        retire(existing);
        return empty(200);
      }
      if (action.kind === 'cancel') {
        existing.active.get(action.key)?.controller.abort();
        return empty(202);
      }
      if (existing.active.size >= maximumActiveRequestsPerSession || existing.active.has(action.key)) {
        return rpcError(action.id, -32000, 'Request limit exceeded');
      }
      const controller = new AbortController();
      // Register before dispatch reaches its first await so concurrent identical IDs cannot enter.
      const pending = dispatch(existing.router, action.body, controller, caller, existing.id);
      const active = { controller, done: pending.done };
      existing.active.set(action.key, active);
      void active.done.finally(() => existing.active.delete(action.key));
      const reply = await pending.result();
      if (reply === null) return rpcError(action.id, -32000, 'Request timed out');
      if (reply === undefined) return empty(202);
      if (reply.length > agentDataHttpBodyLimit) return rpcError(action.id, -32000, 'Response exceeds transport limit');
      return { ...empty(application.status?.(reply) ?? 200, json), body: reply };
    } finally {
      if (head.kind === 'post') posts--;
    }
  }

  async function respond(request) {
    const headers = firstHeaders(request.rawHeaders);
    if (!application.route) return respondMcp(request, headers);
    return application.route(request.method, request.url, headers, caller => {
      const safeHeaders = { ...headers };
      delete safeHeaders.authorization;
      return respondMcp(request, safeHeaders, caller);
    });
  }

  const server = createServer((request, response) => {
    const work = respond(request).catch(() => ({ ...empty(200, json), body: internal })).then(result => {
      if (response.destroyed) return;
      const body = result.body ?? '';
      response.writeHead(result.status, { 'content-length': Buffer.byteLength(body), ...result.headers });
      response.end(body);
    }).catch(() => response.destroy());
    handling.add(work);
    void work.then(() => handling.delete(work));
  });
  server.maxConnections = 128;
  server.requestTimeout = timeout;
  let address;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(policy.port, policy.host, resolve);
    });
    address = server.address();
  } catch (error) {
    await application.close?.();
    throw error;
  }
  return { address, close() {
    closed ??= (async () => {
      closing = true;
      for (const session of sessions.values()) retire(session);
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await stopped;
      await Promise.allSettled([...handling, ...retired]);
      await application.close?.();
    })();
    return closed;
  } };
}
