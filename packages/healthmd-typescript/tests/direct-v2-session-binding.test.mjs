import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assessDirectV2SessionBinding } from '../dist/protocol/direct-v2-session-binding.js';
import { replayDirectV2SessionBinding } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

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
