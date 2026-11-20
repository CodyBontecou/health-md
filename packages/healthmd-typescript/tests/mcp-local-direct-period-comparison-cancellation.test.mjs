import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_PERIOD_CANCEL_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectPeriodComparisonCancellation, serveSyntheticLocalDirectPeriodComparisonEof,
  PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const bytes = text => new Uint8Array(Buffer.from(text));
const digest = value => createHash('sha256').update(value).digest('hex');
const read = name => readFileSync(new URL('./fixtures/' + name, import.meta.url));
const fixtureBytes = read('mcp-local-direct-period-comparison-cancellation-native-v1.json');
assert.equal(digest(fixtureBytes), 'd5a8975e9d8cd30568ab939338370b2647663f3e0e771ba2fe6820b530c3a67b');
const fixture = JSON.parse(fixtureBytes);
assert.equal(fixture.native_receipt_sha256, '07d5214476d779da362dc856b3ed604babfeb140cd64968c88f4d84c8f90ae53');
const periodBytes = read('private-ios-v3-period-comparison-native-v1.json');
assert.equal(digest(periodBytes), 'f5a2fa2ba23413e00b2b3db7a0a10f6a62c29bfdb46ca184a45bba2b293b73be');
const [period] = JSON.parse(periodBytes).cases;
const frames = fixture.stdin_utf8.match(/.*\n/gu);
assert.equal(frames.length, 8);
const cancelFrame = frames.at(-1);
const pendingInput = frames.slice(0, -1).join('');
const scope = Object.freeze({ version: 1, route: 'local_direct_mcp_period_comparison_cancellation', hasRead: true });
const acknowledgement = Object.freeze({
  schema: 'healthmd.native_period_comparison_cancellation_ack', schemaVersion: 1, outcome: 'cancelled', peerClosed: true,
});
const refused = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';

function deferred() {
  let done;
  let fail;
  const promise = new Promise((resolve, reject) => { done = resolve; fail = reject; });
  return { promise, done, fail };
}
function port(runPendingComparison, cancelAndClosePendingComparison) {
  return Object.freeze({
    schema: 'healthmd.native_cancellable_period_comparison_query',
    schemaVersion: 1, runPendingComparison, cancelAndClosePendingComparison,
  });
}
async function* input(text = fixture.stdin_utf8) {
  yield bytes(text);
}
function record(lines) {
  return async line => { lines.push(line); };
}

test('cancel arrives while native work is pending, and reply waits for acknowledgement and terminal owner', async () => {
  const ended = deferred();
  const acknowledged = deferred();
  const cancelCalled = deferred();
  const replyWritten = deferred();
  const lines = [];
  let runCalls = 0;
  let cancelCalls = 0;
  const capability = port(function (query) {
    runCalls += 1;
    assert.equal(this, capability);
    assert.deepEqual(query, bytes(period.query_json_utf8));
    assert.equal(query.length, 482);
    return ended.promise;
  }, function (...args) {
    cancelCalls += 1;
    assert.equal(this, capability);
    assert.deepEqual(args, []);
    cancelCalled.done();
    return acknowledged.promise;
  });
  async function* source() {
    yield bytes(pendingInput);
    assert.equal(runCalls, 1);
    assert.equal(cancelCalls, 0);
    yield bytes(cancelFrame);
    await replyWritten.promise; // Match the real supervisor, which keeps stdin open through the reply.
  }
  const serving = serveSyntheticLocalDirectPeriodComparisonCancellation(scope, source(), async line => {
    lines.push(line);
    if (JSON.parse(line).id === 6) replyWritten.done();
  }, capability);
  await Promise.race([cancelCalled.promise, serving.then(() => assert.fail('cancel callback missing'))]);
  assert.equal(lines.length, 5);
  acknowledged.done(acknowledgement);
  await setImmediate();
  assert.equal(lines.length, 5);
  ended.done();
  await serving;
  assert.equal(runCalls, 1);
  assert.equal(cancelCalls, 1);
  const stdout = lines.join('');
  assert.equal(stdout, fixture.stdout_utf8);
  for (const sample of fixture.cases) {
    assert.equal(Buffer.byteLength(stdout), 3797);
    assert.equal(digest(stdout), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(lines.at(-1)), 257);
    assert.equal(digest(lines.at(-1)), sample.id6_sha256);
  }
  const reply = JSON.parse(lines.at(-1));
  assert.equal(reply.id, 6);
  assert.equal(reply.result.isError, true);
  assert.equal(reply.result.content.length, 1);
  assert.equal(JSON.parse(reply.result.content[0].text).error, 'healthmd_request_cancelled');
});

test('wrong, early, malformed and duplicate notifications do not claim or repeat the sole native cancellation', async () => {
  const ended = deferred();
  const lines = [];
  let runCalls = 0;
  let cancelCalls = 0;
  const capability = port(async () => { runCalls += 1; await ended.promise; }, async () => {
    cancelCalls += 1; ended.done(); return acknowledgement;
  });
  async function* source() {
    yield bytes(frames.slice(0, 6).join('') + cancelFrame);
    assert.equal(runCalls, 0);
    assert.equal(cancelCalls, 0);
    yield bytes(frames[6] + cancelFrame.replace('"requestId":6', '"requestId":7') +
      cancelFrame.replace('"requestId":6', '"requestId":"6"') +
      cancelFrame.replace('"requestId":6', '"requestId":6,"extra":true'));
    assert.equal(runCalls, 1);
    assert.equal(cancelCalls, 0);
    yield bytes(cancelFrame + cancelFrame);
  }
  await serveSyntheticLocalDirectPeriodComparisonCancellation(scope, source(), record(lines), capability);
  assert.equal(cancelCalls, 1);
  assert.equal(lines.join(''), fixture.stdout_utf8);
});

test('missing, wrong or malformed pre-supplied authority does not consume input or call native', async () => {
  let reads = 0;
  let calls = 0;
  async function* unread() { reads += 1; yield bytes(fixture.stdin_utf8); }
  const capability = port(async () => { calls += 1; }, async () => { calls += 1; return acknowledgement; });
  const write = async () => assert.fail('unexpected output');
  for (const candidate of [undefined, { ...capability }, Object.create(capability),
    Object.freeze({ ...capability, runPendingComparison: false }),
    Object.freeze({ ...capability, get cancelAndClosePendingComparison() { reads += 1; return () => {}; } }),
  ]) await assert.rejects(serveSyntheticLocalDirectPeriodComparisonCancellation(scope, unread(), write, candidate), refused);
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonCancellation(Object.freeze({
    ...scope, route: 'local_direct_mcp_period_comparison',
  }), unread(), write, capability), refused);
  assert.equal(reads, 0);
  const denied = [];
  await serveSyntheticLocalDirectPeriodComparisonCancellation(Object.freeze({ ...scope, hasRead: false }),
    input(), record(denied), capability);
  assert.deepEqual(JSON.parse(denied.at(-1)), {
    error: { code: -32003, message: 'The caller lacks the required Health.md read scope.' }, id: 6, jsonrpc: '2.0',
  });
  assert.equal(calls, 0);
});

test('missing or malformed native close acknowledgement drains ownership and never publishes an ID6 result', async () => {
  for (const invalid of [undefined, { ...acknowledgement }, Object.create(acknowledgement),
    Object.freeze({ ...acknowledgement, peerClosed: false }), Object.freeze({ ...acknowledgement, extra: true })]) {
    const ended = deferred();
    const cancelCalled = deferred();
    const lines = [];
    const capability = port(() => ended.promise, async () => { cancelCalled.done(); return invalid; });
    let finished = false;
    const serving = serveSyntheticLocalDirectPeriodComparisonCancellation(scope, input(), record(lines), capability);
    const asserted = assert.rejects(serving, refused).then(() => { finished = true; });
    await Promise.race([cancelCalled.promise, asserted.then(() => assert.fail('cancel callback missing'))]);
    await setImmediate();
    assert.equal(finished, false);
    assert.equal(lines.length, 5);
    ended.done();
    await asserted;
    assert.equal(lines.length, 5);
  }
});

test('early EOF only drains private ownership, and a premature terminal result publishes no page', async () => {
  const ended = deferred();
  const lines = [];
  let calls = 0;
  const capability = port(() => ended.promise, async () => {
    calls += 1; ended.done(); return acknowledgement;
  });
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonCancellation(scope, input(pendingInput), record(lines), capability), refused);
  assert.equal(calls, 1);
  assert.equal(lines.length, 5);
  const early = port(async () => {}, async () => { calls += 1; return acknowledgement; });
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonCancellation(scope, input(), record([]), early), refused);
  assert.equal(calls, 1);
});

test('a failed cancellation writer cannot retire an unsettled native owner or leak the private error', async () => {
  const ended = deferred();
  const cancelCalled = deferred();
  const capability = port(() => ended.promise, async () => { cancelCalled.done(); return acknowledgement; });
  let writes = 0;
  const serving = serveSyntheticLocalDirectPeriodComparisonCancellation(scope, input(), async line => {
    if (JSON.parse(line).id === 6) { writes += 1; throw Error('private writer error'); }
  }, capability);
  const checked = assert.rejects(serving, refused);
  await Promise.race([cancelCalled.promise, checked.then(() => assert.fail('cancel callback missing'))]);
  await setImmediate();
  assert.equal(writes, 0);
  ended.done();
  await checked;
  assert.equal(writes, 1);
});

const positiveMcpBytes = read('mcp-local-direct-period-comparison-native-v1.json');
assert.equal(digest(positiveMcpBytes), '442ea93bf035134b1156547be4ee33265ffec5f9f20835048482505a875e6b47');
const eofInput = JSON.parse(positiveMcpBytes).stdin_utf8;
assert.equal(digest(eofInput), '5efdfa3ba9f8cae24e2a3b0771b373d911b6adae0d58306aada33674f96b71f2');
assert.equal(eofInput, pendingInput);
const eofScope = Object.freeze({ version: 1, route: 'local_direct_mcp_period_comparison_eof', hasRead: true });

test('clean EOF after starting the fixed comparison emits the measured cancellation only after native close and drain', async () => {
  const runStarted = deferred();
  const ended = deferred();
  const acknowledged = deferred();
  const cancelCalled = deferred();
  const lines = [];
  let runCalls = 0;
  let cancelCalls = 0;
  let inputEnded = false;
  const capability = port(query => {
    runCalls += 1;
    assert.deepEqual(query, bytes(period.query_json_utf8));
    runStarted.done();
    return ended.promise;
  }, () => {
    cancelCalls += 1;
    assert.equal(inputEnded, true);
    cancelCalled.done();
    return acknowledged.promise;
  });
  async function* source() {
    yield bytes(eofInput);
    await runStarted.promise;
    assert.equal(cancelCalls, 0);
    inputEnded = true;
  }
  const serving = serveSyntheticLocalDirectPeriodComparisonEof(eofScope, source(), record(lines), capability);
  await Promise.race([cancelCalled.promise, serving.then(() => assert.fail('EOF cancellation callback missing'))]);
  assert.equal(lines.length, 5);
  ended.done();
  await setImmediate();
  assert.equal(lines.length, 5);
  acknowledged.done(acknowledgement);
  await serving;
  assert.equal(runCalls, 1);
  assert.equal(cancelCalls, 1);
  assert.equal(lines.join(''), fixture.stdout_utf8);
  for (const sample of fixture.cases) {
    assert.equal(Buffer.byteLength(lines.join('')), 3797);
    assert.equal(digest(lines.join('')), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(lines.at(-1)), 257);
    assert.equal(digest(lines.at(-1)), sample.id6_sha256);
  }
});

test('EOF entry rejects explicit cancellation and abnormal stream termination while privately draining', async () => {
  for (const failure of ['notification', 'input error']) {
    const ended = deferred();
    let cancelCalls = 0;
    const capability = port(() => ended.promise, async () => {
      cancelCalls += 1;
      ended.done();
      return acknowledgement;
    });
    async function* source() {
      yield bytes(eofInput);
      if (failure === 'notification') yield bytes(cancelFrame);
      else throw Error('unexpected stream failure');
    }
    const lines = [];
    await assert.rejects(serveSyntheticLocalDirectPeriodComparisonEof(eofScope, source(), record(lines), capability), refused);
    assert.equal(cancelCalls, 1);
    assert.equal(lines.length, 5);
  }
});

test('EOF admission requires its own marker and valid native close acknowledgement for a pending request', async () => {
  let runs = 0;
  let cancels = 0;
  const ended = deferred();
  const invalid = port(() => { runs += 1; return ended.promise; }, async () => {
    cancels += 1;
    ended.done();
    return Object.freeze({ ...acknowledgement, peerClosed: false });
  });
  const lines = [];
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonEof(scope, input(eofInput), record(lines), invalid), refused);
  assert.equal(runs, 0);
  assert.equal(lines.length, 0);
  const beforeQuery = frames.slice(0, -2).join('');
  await serveSyntheticLocalDirectPeriodComparisonEof(eofScope, input(beforeQuery), record(lines), invalid);
  assert.equal(runs, 0);
  assert.equal(cancels, 0);
  assert.equal(lines.length, 5);
  lines.length = 0;
  await assert.rejects(serveSyntheticLocalDirectPeriodComparisonEof(eofScope, input(eofInput), record(lines), invalid), refused);
  assert.equal(runs, 1);
  assert.equal(cancels, 1);
  assert.equal(lines.length, 5);
});
