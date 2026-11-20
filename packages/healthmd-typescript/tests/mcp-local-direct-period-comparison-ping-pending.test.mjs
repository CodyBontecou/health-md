import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import {
  PrivateLocalDirectCapabilitiesScope, serveSyntheticLocalDirectPeriodComparisonPingPending,
} from '../dist/desktop/mcp-local-direct-capabilities-conformance.js';

const old = JSON.parse(readFileSync(new URL('./fixtures/mcp-local-direct-period-comparison-cancellation-native-v1.json', import.meta.url)));
const [period] = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-period-comparison-native-v1.json', import.meta.url))).cases;
const last = old.stdin_utf8.lastIndexOf('{"jsonrpc":"2.0","method":"notifications/cancelled"');
const prefix = old.stdin_utf8.slice(0, last);
const cancel = old.stdin_utf8.slice(last);
const ping = '{"jsonrpc":"2.0","id":7,"method":"ping","params":{}}\n';
const nativePing = '{"id":7,"jsonrpc":"2.0","result":{}}\n';
const sha = value => createHash('sha256').update(value).digest('hex');
const bytes = text => new Uint8Array(Buffer.from(text));
assert.equal(sha(prefix + ping + cancel), '5cdea18d74d8de196bd19dc7bf53dab6dac723e9843c12cb6c5e7ab9e163cd24');
const marker = Object.freeze({ version: 1, route: 'local_direct_mcp_period_comparison_ping_pending', hasRead: true });
const nativeTerminal = Object.freeze({
  schema: 'healthmd.native_period_comparison_cancellation_ack', schemaVersion: 1,
  outcome: 'cancelled', peerClosed: true,
});
const unavailable = error => error instanceof PrivateLocalDirectCapabilitiesScope;
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function bound(run, cancel) {
  return Object.freeze({
    schema: 'healthmd.native_cancellable_period_comparison_query', schemaVersion: 1,
    runPendingComparison: run, cancelAndClosePendingComparison: cancel,
  });
}

test('one fixed ping flushes while the comparison is held; only explicit cancellation can release the native terminal', async () => {
  const finished = deferred();
  const acknowledged = deferred();
  const cancelling = deferred();
  const replied = deferred();
  const lines = [];
  const calls = [];
  const port = bound(async query => {
    calls.push('start');
    assert.deepEqual(query, bytes(period.query_json_utf8));
    return finished.promise;
  }, () => {
    calls.push('cancel');
    cancelling.resolve();
    return acknowledged.promise;
  });
  async function* input() {
    yield bytes(prefix);
    assert.deepEqual(calls, ['start']);
    yield bytes(ping);
    assert.equal(lines.at(-1), nativePing);
    assert.deepEqual(calls, ['start']);
    yield bytes(cancel);
    await replied.promise;
  }
  const serving = serveSyntheticLocalDirectPeriodComparisonPingPending(marker, input(), async line => {
    lines.push(line);
    if (JSON.parse(line).id === 6) replied.resolve();
  }, port);
  await Promise.race([cancelling.promise, serving.then(() => assert.fail('cancel callback missing'))]);
  assert.equal(lines.length, 6);
  acknowledged.resolve(nativeTerminal);
  await setImmediate();
  assert.equal(lines.length, 6);
  finished.resolve();
  await serving;
  assert.deepEqual(calls, ['start', 'cancel']);
  const output = lines.join('');
  assert.equal(Buffer.byteLength(output), 3834);
  assert.equal(sha(output), '4382c3f35b44d2903aac34f5e86bd8e55131b198e9338b0880857f6ba19d802a');
  assert.equal(sha(lines[5]), '3f7fc0e12f0c0eddc59a6a78680fab503282b6d9eb302417bf5788048b2d6ff4');
  assert.equal(sha(lines[6]), 'd1defd8a3359efa0944f7c8e99e406f0415506970da7eaf61e371c1b8b786afd');
});

test('early ping or a wrong marker cannot start a native operation', async () => {
  async function* input() { yield bytes(ping + prefix); }
  const port = bound(assert.fail, assert.fail);
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonPingPending(marker, input(), assert.fail, port), unavailable);
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonPingPending(Object.freeze({
    ...marker, route: 'local_direct_mcp_period_comparison_cancellation',
  }), input(), assert.fail, port), unavailable);
});

test('refuses pre-pong cancel, wrong ID, missing or extra parameters, and a second ping', async () => {
  for (const [wire, pingWasWritten] of [
    [cancel, false], [ping.replace('"id":7', '"id":8'), false],
    [ping.replace(',"params":{}', ''), false], [ping.replace('"params":{}', '"params":{"x":true}'), false],
    [ping + ping, true],
  ]) {
    const finished = deferred();
    const lines = [];
    const calls = [];
    const port = bound(() => { calls.push('start'); return finished.promise; }, async () => {
      calls.push('drain');
      finished.resolve();
      return nativeTerminal;
    });
    async function* input() { yield bytes(prefix + wire); }
    await assert.rejects(serveSyntheticLocalDirectPeriodComparisonPingPending(marker, input(),
      async line => { lines.push(line); }, port), unavailable);
    assert.deepEqual(calls, ['start', 'drain']);
    assert.equal(lines.length, pingWasWritten ? 6 : 5);
    assert.equal(lines.includes(nativePing), pingWasWritten);
    assert.ok(lines.every(line => JSON.parse(line).id !== 6));
  }
});
