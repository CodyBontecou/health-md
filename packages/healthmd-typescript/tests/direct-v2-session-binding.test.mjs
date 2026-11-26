import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assessDirectV2SessionBinding } from '../dist/protocol/direct-v2-session-binding.js';
import { replayDirectV2SessionBinding } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';
import { admitDirectV2LiveSession } from '../dist/desktop/internal/direct-v2-session-binding-replay.mjs';

const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
const exact = { request: '{}', accepted: '{}', session: '{}', nanos: [0, 0, 0, 0] };
const reopen = { phase: 'reopen', scope: 1, candidate: exact, saved: { scope: null, version: 2, exact } };
const frame = checks => ({ version: 1, role: 'direct_v2_session_binding_compare', checks });

test('an unscoped journal updates its schema without inheriting negotiated scope', async () => {
  assert.deepEqual(await assessDirectV2SessionBinding(reopen, sha256), { action: 'upgrade', version: 3 });
  assert.deepEqual(await replayDirectV2SessionBinding(frame([reopen])), { actions: [{ action: 'upgrade', version: 3 }] });
});

test('exact wire bytes cannot hide an unequal retained timestamp fraction', async () => {
  const crossed = { ...reopen, candidate: { ...exact, nanos: [0, 1, 0, 0] } };
  assert.deepEqual(await assessDirectV2SessionBinding(crossed, sha256), { action: 'refuse', reason: 'durable v2 transfer session changed' });
});

test('live session admission requires both the new binding and the compact retained binding', async () => {
  const job = '00000000-0000-0000-0000-000000000001';
  const peer = { source_installation_id: job, destination_installation_id: '00000000-0000-0000-0000-000000000002' };
  const requestBody = '{}';
  const fingerprint = await sha256(requestBody);
  const initial = {
    phase: 'initial', scope: 1, job, source: peer.source_installation_id, product: 'generated_files_v1',
    accepted: { job, product: 'generated_files_v1', peer, fingerprint },
    session: { job, peer, fingerprint, targetBytes: '33554432' },
  };
  const digests = { request: fingerprint, accepted: 'a'.repeat(64), session: 'b'.repeat(64), nanos: [0, 0, 0, 0] };
  const retained = { ...reopen, candidate: digests, saved: { ...reopen.saved, exact: digests } };
  assert.equal(await admitDirectV2LiveSession({ initial, retained: null }, requestBody), true);
  assert.equal(await admitDirectV2LiveSession({ initial, retained }, requestBody), true);
  assert.equal(await admitDirectV2LiveSession({ initial, retained }, '{"changed":true}'), false);
  assert.equal(await admitDirectV2LiveSession({
    initial: { ...initial, session: { ...initial.session, targetBytes: '33554431' } }, retained,
  }, requestBody), false);
  for (const changed of [
    { ...retained, scope: null },
    { ...retained, candidate: { ...digests, nanos: [0, 0, 0, 1] } },
    { ...retained, candidate: { ...digests, request: 'c'.repeat(64) } },
  ]) {
    assert.equal(await admitDirectV2LiveSession({ initial, retained: changed }, requestBody), false);
  }
});

test('the private role refuses unsupported scope, fractional nanoseconds and surplus facts', async () => {
  for (const invalid of [
    [], Array(65).fill(reopen), [{ ...reopen, scope: 2 }],
    [{ ...reopen, candidate: { ...exact, nanos: [0, 0, 0, 0.1] } }],
    [{ ...reopen, saved: { ...reopen.saved, destinationPath: '/synthetic' } }],
  ]) await assert.rejects(replayDirectV2SessionBinding(frame(invalid)));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_SESSION_BINDING_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 session binding / ${name}`, async () => {
      assert.deepEqual(await replayDirectV2SessionBinding(input), expected);
    });
  }
}
