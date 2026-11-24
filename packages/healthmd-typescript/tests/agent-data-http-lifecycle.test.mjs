import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { startAgentDataHttpListener } from '../dist/desktop/internal/agent-data-http-listener.mjs';
import { agentDataHttpPolicy } from '../dist/desktop/internal/agent-data-http-policy.mjs';
import { privateAgentDataHttpOwner } from '../dist/desktop/internal/private-agent-data-serve-cli.mjs';

const protocol = '2025-11-25';
const all = { type: 'all_available' };
const grantJson = JSON.stringify({ schema: 'healthmd.agent_data_grant', schema_version: 1,
  metrics: all, sources: all, dates: all, times: all, detail_levels: ['common'], bulk_download: true });
const snapshot = { status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1,
  backing: 'database', indexRevision: 'a'.repeat(64), records: [], artifacts: [] };
const call = (method, id, params) => ({ jsonrpc: '2.0', method, id, params });
const query = id => call('tools/call', id, { name: 'healthmd_data_records', arguments: {
  metrics: all, detail_level: 'common', page: { max_items: 1, max_bytes: 4096, cursor: null },
} });
const cancel = id => call('notifications/cancelled', undefined, { requestId: id });

async function listen(t) {
  const drained = Promise.withResolvers();
  let waitingRead;
  let waitingDispatch;
  let reads = 0;
  let hold = true;
  let closures = 0;
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 300_000) waitingDispatch?.resolve(() => callback(...args));
    return realTimeout(callback, delay, ...args);
  });
  const owner = privateAgentDataHttpOwner({
    async loadGrant() { return { status: 'success', grantJson }; },
    async loadSnapshot() { return { status: 'success', schema: 'healthmd.native_agent_data_catalog_snapshot',
      schemaVersion: 1, backing: 'database', indexRevision: snapshot.indexRevision, records: [] }; },
    async loadRecordsSnapshot() {
      reads++;
      waitingRead?.resolve();
      if (hold) await drained.promise;
      return snapshot;
    },
    close() { closures++; },
  });
  const listener = await startAgentDataHttpListener(agentDataHttpPolicy('127.0.0.1:0'), 'database', owner);
  function release() { hold = false; drained.resolve(); }
  t.after(async () => {
    release();
    await listener.close();
    assert.equal(closures, 1);
  });
  const port = listener.address.port;
  async function request(session, body, method = 'POST', path = '/mcp') {
    const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
    if (session) Object.assign(headers, { 'mcp-session-id': session, 'mcp-protocol-version': protocol });
    const reply = await fetch(`http://127.0.0.1:${port}${path}`,
      { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return { status: reply.status, session: reply.headers.get('mcp-session-id'), body: await reply.text() };
  }
  const wait = (signal, reply) => Promise.race([signal.promise, reply.then(() => assert.fail('query replied before dispatch'))]);
  return { port, release, request, reads: () => reads, async dispatched(session, body, waitForRead = false) {
    waitingDispatch = Promise.withResolvers();
    waitingRead = waitForRead ? Promise.withResolvers() : undefined;
    const reply = request(session, body);
    const expire = await wait(waitingDispatch, reply);
    if (waitingRead) await wait(waitingRead, reply);
    waitingDispatch = waitingRead = undefined;
    return { reply, expire };
  }, async initialize() {
    const initialized = await request(undefined, call('initialize', 0, { protocolVersion: protocol, capabilities: {} }));
    assert.equal(initialized.status, 200);
    assert.ok(initialized.session);
    assert.equal((await request(initialized.session, call('notifications/initialized'))).status, 202);
    return initialized.session;
  } };
}

test('cancelled HTTP reads retain bounded ownership until drain and only within their session', async t => {
  const host = await listen(t);
  const session = await host.initialize();
  for (let id = 1; id <= 128; id++) {
    const { reply } = await host.dispatched(session, query(id), id === 1);
    assert.equal((await host.request(session, cancel(id))).status, 202);
    assert.match((await reply).body, /healthmd_request_cancelled/u);
  }
  const rejected = await host.request(session, query(129));
  assert.deepEqual(JSON.parse(rejected.body).error, { code: -32000, message: 'Request limit exceeded' });
  assert.equal(host.reads(), 1);
  const other = await host.initialize();
  const second = await host.dispatched(other, query(1), true);
  host.release();
  assert.equal(JSON.parse((await second.reply).body).result.isError, false);
  for (let retry = 0; retry < 20; retry++) {
    const reply = JSON.parse((await host.request(session, query(129))).body);
    if (reply.result) {
      assert.equal(reply.result.isError, false);
      return;
    }
    assert.equal(reply.error.message, 'Request limit exceeded');
    await nextTurn();
  }
  assert.fail('held request ownership did not drain');
});

test('HTTP timeout cancels the waiter, and TTL refresh and expiry follow the session clock', async t => {
  const host = await listen(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const session = await host.initialize();
  const { reply, expire } = await host.dispatched(session, query(2), true);
  expire();
  const timedOut = await reply;
  assert.deepEqual(JSON.parse(timedOut.body).error, { code: -32000, message: 'Request timed out' });
  assert.equal(JSON.parse((await host.request(session, query(2))).body).error.message, 'Request limit exceeded');
  now = 600_000;
  assert.equal((await host.request(session, call('ping', 3))).status, 200);
  now = 1_200_001;
  assert.equal((await host.request(session, undefined, 'GET', '/healthz')).status, 200);
  assert.equal((await host.request(session, call('ping', 4))).status, 404);
  assert.equal((await host.request(session, undefined, 'DELETE')).status, 404);
  assert.ok(await host.initialize());
});

test('disconnecting during upload leaves HTTP intake usable', async t => {
  const host = await listen(t);
  const socket = connect({ host: '127.0.0.1', port: host.port });
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  socket.resume();
  socket.end('POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Length: 300\r\n\r\n{');
  await once(socket, 'close');
  assert.ok(await host.initialize());
});
