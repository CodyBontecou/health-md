import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV2ExportBinding } from '../dist/operations/direct-v2-export-binding.js';
import { replayDirectV2ExportBinding } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const source = '00000000-0000-0000-0000-00000000000a';
const local = '00000000-0000-0000-0000-00000000000b';
const frame = checks => ({ version: 1, role: 'direct_v2_export_binding_compare', checks });
const request = {
  phase: 'request', source, selected: source, generated: true, wireDestination: true, localDestination: 'utf8',
};

test('a crossed selected source takes precedence over destination errors', () => {
  const check = { ...request, selected: local, wireDestination: false, localDestination: 'invalid_encoding' };
  assert.deepEqual(planDirectV2ExportBinding(check), { action: 'unpaired', device: source });
});

test('a matching saved source still requires the saved local installation', () => {
  const check = {
    phase: 'retained', selected: source, local,
    saved: { source_installation_id: source, destination_installation_id: source },
  };
  assert.deepEqual(replayDirectV2ExportBinding(frame([check])), { actions: [{ action: 'unpaired', device: source }] });
});

test('the private role accepts only bounded typed binding facts', () => {
  assert.deepEqual(replayDirectV2ExportBinding(frame([request])), { actions: [{ action: 'admit' }] });
  for (const invalid of [
    [], Array(65).fill(request), [{ ...request, source: source.toUpperCase() }],
    [{ ...request, localDestination: '/synthetic/root' }], [{ ...request, wireDestination: 'yes' }],
    [{ ...request, actualPath: '/synthetic/root' }],
  ]) {
    assert.throws(() => replayDirectV2ExportBinding(frame(invalid)));
  }
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V2_EXPORT_BINDING_ORACLE;
if (oracle) {
  for (const { name, frame: input, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v2 export binding / ${name}`, () => {
      assert.deepEqual(input.checks.map(planDirectV2ExportBinding), expected.actions);
      assert.deepEqual(replayDirectV2ExportBinding(input), expected);
    });
  }
}
