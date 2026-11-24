import assert from 'node:assert/strict';
import test from 'node:test';
import { admitAgentDataHttpHead, agentDataHttpBodyLimit, agentDataHttpPolicy,
  prepareAgentDataHttpRequest } from '../dist/desktop/internal/agent-data-http-policy.mjs';
import { losslessJson } from '../dist/encoding/json.js';

const bind = '127.0.0.1:8765';
const headers = { host: bind, accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
const policy = agentDataHttpPolicy(bind);
const body = value => Buffer.from(value);
const version = '2025-11-25';

function head(method = 'POST', fields = headers, path = '/mcp') {
  return admitAgentDataHttpHead(policy, { path, method, headers: fields });
}
async function serialize(value) {
  const bytes = [];
  await losslessJson.writeCanonical(value, { async write(bytesChunk) { bytes.push(Buffer.from(bytesChunk)); } }, async () => {});
  return Buffer.concat(bytes).toString();
}

test('HTTP admission applies literal host ports, origin restriction and before-body protocol checks', () => {
  const scoped = agentDataHttpPolicy(bind, ['localhost:8765'], ['http://localhost:8888']);
  const allowed = { host: 'LOCALHOST:8765', origin: 'http://localhost:8888' };
  assert.equal(scoped.admits(allowed), true);
  assert.equal(scoped.admits({ ...allowed, host: 'localhost:8766' }), false);
  assert.equal(scoped.admits({ ...allowed, origin: 'http://localhost:8889' }), false);
  assert.throws(() => agentDataHttpPolicy('0.0.0.0:8765'), /bind to loopback/u);
  assert.throws(() => agentDataHttpPolicy(bind, ['example.invalid']), /only loopback/u);
  assert.throws(() => agentDataHttpPolicy('[::1]:8765'), /only loopback/u);
  assert.throws(() => agentDataHttpPolicy(bind, [], ['http://[::1]:8765']), /only loopback/u);
  assert.equal(agentDataHttpPolicy('[::1]:8765', ['[::1]']).host, '::1');
  assert.equal(head('GET', { ...headers, host: 'example.invalid' }).status, 403);
  assert.equal(head('GET', { ...headers, host: 'example.invalid' }, '/other').status, 403);
  assert.equal(head('GET', { ...headers, 'mcp-session-id': 'session' }).status, 400);
  assert.equal(head('GET').headers.allow, 'POST, DELETE');
  assert.equal(head('GET', headers, '/healthz').body, 'ok');
});

test('HTTP initialization negotiates the exact protocol and retains lossless JSON-RPC identifiers', async () => {
  const raw = body('{"jsonrpc":"2.0","id":9007199254740993,"method":"initialize","params":{"protocolVersion":"unknown"}}');
  const init = await prepareAgentDataHttpRequest(head(), headers, raw);
  assert.equal(init.kind, 'initialize');
  assert.equal(init.version, version);
  const normalized = await serialize(init.value);
  assert.equal(normalized, '{"id":9007199254740993,"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2025-11-25"}}');
  const invalid = await prepareAgentDataHttpRequest(head(), headers, body('{"jsonrpc":"1.0","id":18446744073709551615}'));
  assert.match(await serialize(invalid.value), /"id":18446744073709551615/u);
});

test('HTTP distinguishes media, body caps, missing sessions, delete, and cancellation', async () => {
  assert.equal((await prepareAgentDataHttpRequest(head(), headers, Buffer.alloc(agentDataHttpBodyLimit + 1))).status, 413);
  const unsupported = { ...headers, accept: 'application/json' };
  assert.equal((await prepareAgentDataHttpRequest(head('POST', unsupported), unsupported, body('{'))).status, 406);
  const session = { ...headers, 'mcp-session-id': 'current', 'mcp-protocol-version': version };
  const rejected = { ...session, accept: 'text/plain' };
  assert.equal((await prepareAgentDataHttpRequest(head('POST', rejected), rejected, body('{'),
    () => assert.fail('rejected media must not refresh session activity'))).status, 406);
  assert.equal((await prepareAgentDataHttpRequest(head('POST', session), session, body('{'))).status, 404);
  assert.deepEqual(await prepareAgentDataHttpRequest(head('DELETE', session), session, body(''), version),
    { kind: 'delete', sessionId: 'current' });
  const cancelled = await prepareAgentDataHttpRequest(head('POST', session), session,
    body('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":123}}'), version);
  assert.deepEqual(cancelled, { kind: 'cancel', sessionId: 'current', key: '123' });
});
