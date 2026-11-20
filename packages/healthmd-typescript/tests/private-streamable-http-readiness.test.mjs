import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createPrivateHttpMetadataSession,
  createPrivateHttpReadinessSession,
} from '../dist/desktop/private-streamable-http-metadata.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-streamable-http-readiness-native-v1.json', import.meta.url)));
const [initial, initialized, denied, ready] = fixture.observations[0].frames.map(row => row.request);

function setup(sessionId, result = () => ({ ready: true })) {
  let now = 1;
  const calls = { allocate: 0, clock: 0, backend: 0 };
  const clock = Object.freeze({
    allocateSessionId() { calls.allocate += 1; return sessionId; },
    nowMonotonicMilliseconds() { calls.clock += 1; return now; },
  });
  const backend = Object.freeze({ readReadiness() { calls.backend += 1; return result(); } });
  return { handle: createPrivateHttpReadinessSession(clock, backend), clock, backend, calls, time(value) { now = value; } };
}

test('both ordinary native readiness calls match ordered application metadata and 105 exact bytes', () => {
  for (const observed of fixture.observations) {
    const { handle, calls } = setup(observed.backend.calls[0], () => ({ ...observed.backend.result }));
    for (const [index, { request, expected }] of observed.frames.entries()) {
      const result = handle(request);
      assert.equal(result.status, expected.status);
      assert.deepEqual(result.headers, expected.headers);
      assert.equal(Buffer.byteLength(result.body), expected.bodyBytes);
      assert.equal(createHash('sha256').update(result.body).digest('hex'), expected.bodySha256);
      assert.equal(calls.backend, index === 3 ? 1 : 0);
    }
    assert.deepEqual(calls, { allocate: 1, clock: 3, backend: 1 });
  }
});

test('Origin, readiness order, wrong session, protocol, grammar and expiry deny before backend', () => {
  const { handle, calls, time } = setup(initialized.sessionId);
  assert.equal(handle(denied).status, 403);
  assert.deepEqual(calls, { allocate: 0, clock: 0, backend: 0 });
  assert.equal(handle(initial).status, 200);
  assert.equal(handle(ready), undefined);
  assert.equal(handle(initialized).status, 202);
  assert.equal(handle({ ...ready, sessionId: fixture.observations[1].backend.calls[0] }).status, 404);
  assert.equal(handle({ ...ready, protocolVersion: '2025-06-18' }), undefined);
  assert.equal(handle({ ...ready, body: ready.body.replace('healthmd_status', 'healthmd_doctor') }), undefined);
  assert.equal(handle({ ...ready, body: ready.body.replace('"arguments":{}', '"arguments":{"unsupported":true}') }), undefined);
  assert.equal(handle({ ...ready, origin: 'http://localhost:3000' }), undefined);
  assert.equal(handle(denied).status, 403);
  time(600_002);
  assert.equal(handle(ready).status, 404);
  assert.equal(calls.backend, 0);
});

test('valid authority is called once, malformed receipts and throws consume admission without fallback', () => {
  let getter = 0;
  for (const result of [
    () => ({ ready: false }), () => ({ ready: true, raw: '{}' }), () => Object.create({ ready: true }),
    () => ({ get ready() { getter += 1; return true; } }),
    () => Promise.resolve({ ready: true }), () => { throw Error('private fixture error'); },
  ]) {
    const { handle, calls } = setup(initialized.sessionId, result);
    handle(initial);
    handle(initialized);
    assert.equal(handle(ready), undefined);
    assert.equal(handle(ready), undefined);
    assert.equal(calls.backend, 1);
  }
  assert.equal(getter, 0);
});

test('backend is explicit, bound and cannot be selected by the original metadata entry', () => {
  const { clock, calls, handle } = setup(initialized.sessionId);
  const previous = createPrivateHttpMetadataSession(clock);
  assert.throws(() => createPrivateHttpReadinessSession(clock, { readReadiness() {} }));
  let accessorReads = 0;
  assert.throws(() => createPrivateHttpReadinessSession(clock, Object.freeze({ get readReadiness() {
    accessorReads += 1;
    return () => ({ ready: true });
  } })));
  assert.equal(accessorReads, 0);
  previous(initial);
  previous(initialized);
  assert.equal(previous(ready), undefined);
  assert.equal(calls.backend, 0);
  handle(initial);
  handle(initialized);
  assert.equal(handle(ready).status, 200);
  assert.equal(handle(ready), undefined);
  assert.equal(handle({ ...ready, body: '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' }), undefined);
  assert.equal(calls.backend, 1);
});

test('an accidental rejected native Promise is refused and arbitrary thenables stay inert', async () => {
  let thenReads = 0;
  for (const result of [
    () => Promise.reject(Error('unexpected asynchronous readiness')),
    () => ({ get then() { thenReads += 1; throw Error('then getter must remain inert'); } }),
  ]) {
    const { handle, calls } = setup(initialized.sessionId, result);
    assert.equal(handle(initial).status, 200);
    assert.equal(handle(initialized).status, 202);
    assert.equal(handle(ready), undefined);
    assert.equal(handle(ready), undefined);
    assert.equal(calls.backend, 1);
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(thenReads, 0);
});
