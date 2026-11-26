import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectDurableExportOpen } from '../dist/operations/direct-durable-export-open.js';
import { replayDirectDurableExportOpen } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const frame = reads => ({ version: 1, role: 'direct_durable_export_open_compare', reads });
const missing = { phase: 'probe', canCreate: true, read: { kind: 'missing' } };
const exact = {
  phase: 'probe', canCreate: false, read: {
    kind: 'retained', completed: true, savedRequest: '{"job":1}', requestedRequest: '{"job":1}',
    savedDestination: '/synthetic/é', requestedDestination: '/synthetic/é',
  },
};

test('a locked missing record never opens a second create window', () => {
  const locked = { ...missing, phase: 'locked' };
  assert.deepEqual(replayDirectDurableExportOpen(frame([missing, locked])), { actions: ['create', 'missing'] });
});

test('a completed record must have an exact request and destination', () => {
  const changed = { ...exact, read: { ...exact.read, requestedDestination: '/synthetic/e\u0301' } };
  assert.deepEqual(replayDirectDurableExportOpen(frame([exact, changed])), { actions: ['cached', 'changed'] });
});

test('the private role refuses malformed facts and batches outside its bound', () => {
  for (const invalid of [
    [], Array(33).fill(missing), [{ ...missing, phase: 'after' }],
    [{ ...missing, read: { kind: 'read_failed', detail: 'synthetic' } }],
    [{ ...exact, read: { ...exact.read, requestedDestination: false } }],
    [{ ...exact, read: { ...exact.read, requestedDestination: 'x'.repeat(32_768) } }],
    [{ ...exact, read: { ...exact.read, requestedRequest: 'x'.repeat(1024 * 1024 + 1) } }],
  ]) {
    assert.throws(() => replayDirectDurableExportOpen(frame(invalid)));
  }
});

const oracle = process.env.HEALTHMD_TEST_DURABLE_EXPORT_OPEN_ORACLE;
if (oracle) {
  for (const { name, reads, actions } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native durable reopen / ${name}`, () => {
      assert.deepEqual(reads.map(planDirectDurableExportOpen), actions);
      assert.deepEqual(replayDirectDurableExportOpen(frame(reads)), { actions });
    });
  }
}
