import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createPrivateHttpMetadataSession } from '../dist/desktop/private-streamable-http-metadata.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-streamable-http-metadata-native-v1.json', import.meta.url)));
const [seed] = fixture.observations;
const [initialize, initialized, denied, tools] = seed.map(row => row.request);

function authority(sessionId) {
  const counts = { allocate: 0, clock: 0 };
  let milliseconds = 1;
  const session = createPrivateHttpMetadataSession(Object.freeze({
    allocateSessionId() { counts.allocate += 1; return sessionId; },
    nowMonotonicMilliseconds() { counts.clock += 1; return milliseconds; },
  }));
  return { session, counts, time(value) { milliseconds = value; } };
}

test('two real native lifecycles match exact application status, ordered headers and body bytes', () => {
  assert.equal(fixture.observations.length, 2);
  for (const rows of fixture.observations) {
    const { session, counts } = authority(rows[1].request.sessionId);
    for (const { request, expected } of rows) {
      const result = session(request);
      assert.equal(result.status, expected.status);
      assert.deepEqual(result.headers, expected.headers);
      assert.equal(Buffer.byteLength(result.body), expected.bodyBytes);
      assert.equal(createHash('sha256').update(result.body).digest('hex'), expected.bodySha256);
    }
    assert.deepEqual(counts, { allocate: 1, clock: 3 });
  }
});

test('origin denial precedes ownership and does not allocate or advance time or readiness', () => {
  const { session, counts } = authority(initialized.sessionId);
  assert.equal(session(denied).status, 403);
  assert.deepEqual(counts, { allocate: 0, clock: 0 });
  assert.equal(session(initialize).status, 200);
  assert.equal(session(tools), undefined);
  assert.equal(session(initialized).status, 202);
  assert.equal(session(denied).status, 403);
  assert.equal(session(tools).status, 200);
  assert.equal(session(tools), undefined);
  assert.equal(session(initialize), undefined);
});

test('scope and negotiated version are bounded, while native-style idle expiry is port-fed', () => {
  const { session, counts, time } = authority(initialized.sessionId);
  assert.equal(session({ ...initialize, body: '{}'}), undefined);
  assert.equal(session({ ...initialize, host: 'remote.example.invalid'}), undefined);
  assert.equal(session({ ...initialize, origin: 'http://localhost:3000'}), undefined);
  assert.deepEqual(counts, { allocate: 0, clock: 0 });
  assert.equal(session(initialize).status, 200);
  assert.equal(session({ ...initialized, protocolVersion: '2025-06-18' }), undefined);
  assert.equal(session({ ...initialized, sessionId: fixture.observations[1][1].request.sessionId }).status, 404);
  time(600_001);
  assert.equal(session(initialized).status, 202);
  time(1_200_002);
  assert.equal(session(denied).status, 403);
  assert.equal(session(tools).status, 404);
  assert.equal(counts.allocate, 1);
});

test('malformed authority or rollback of the monotonic input cannot allocate or resolve a session', () => {
  assert.throws(() => createPrivateHttpMetadataSession({ allocateSessionId() {}, nowMonotonicMilliseconds() {} }));
  const { session, counts, time } = authority(initialized.sessionId);
  time(Number.NaN);
  assert.equal(session(initialize), undefined);
  assert.equal(counts.allocate, 0);
  time(5);
  assert.equal(session(initialize).status, 200);
  time(4);
  assert.equal(session(initialized), undefined);
  assert.throws(() => session(Object.create(initialized)));
});
