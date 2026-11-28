import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mergeAppleDriveFinalBytes } from '../dist/operations/internal/apple-drive-final-bytes.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('fixtures/apple-drive-final-bytes-native-v1.json', import.meta.url));
assert.equal(sha(fixture), '3d48d836a87d3a9638b51d0abf0fc4cad6d671f9ad1fb16d8fad084573fbe7b2');
const witnesses = JSON.parse(fixture);

test('Apple Drive final bytes match Swift across all four write intents and scoped-policy admissions', () => {
  assert.equal(witnesses.length, 37);
  for (const witness of witnesses) {
    const baselines = [];
    const dailyNotePolicy = witness.scope_profile === null ? undefined : {
      recordProfile: witness.scope_profile,
      merge(existing) {
        baselines.push(Buffer.from(existing, 'utf8').toString('base64'));
        if (witness.scope_failure !== null) throw Error(witness.scope_failure);
        return witness.scope_result;
      },
    };
    const input = {
      intent: witness.intent,
      baseline: witness.baseline_base64 === null ? null : Buffer.from(witness.baseline_base64, 'base64'),
      fragment: Buffer.from(witness.fragment_base64, 'base64'),
      dailyNotePolicy,
    };
    if (witness.expected.outcome === 'checksumMismatch') {
      assert.throws(() => mergeAppleDriveFinalBytes(input), { message: 'checksumMismatch' }, witness.name);
    } else {
      const result = mergeAppleDriveFinalBytes(input);
      if (witness.expected.outcome === 'remoteConflict') {
        assert.deepEqual(result, { outcome: 'remote_conflict' }, witness.name);
      } else {
        assert.equal(result.outcome, 'merged', witness.name);
        assert.equal(Buffer.from(result.bytes).toString('base64'), witness.expected.bytes_base64, witness.name);
        assert.equal(sha(result.bytes), witness.expected.sha256, witness.name);
      }
    }
    assert.deepEqual(baselines, witness.scope_baselines_base64, witness.name);
  }
});

test('Apple Drive final bytes own the selected fragment or repeated baseline', () => {
  const baseline = Buffer.from('old\n\nnew');
  const fragment = Buffer.from('new');
  const appended = mergeAppleDriveFinalBytes({ intent: 'append', baseline, fragment });
  const overwritten = mergeAppleDriveFinalBytes({ intent: 'overwrite', baseline, fragment });
  baseline.fill(0);
  fragment.fill(0);
  assert.deepEqual(Buffer.from(appended.bytes), Buffer.from('old\n\nnew'));
  assert.deepEqual(Buffer.from(overwritten.bytes), Buffer.from('new'));
});
