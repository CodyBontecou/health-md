import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareAutomationComposerDraft } from '../dist/operations/internal/automation-composer-draft-host.js';

const fixture = readFileSync(new URL('./fixtures/automation-android-scheduled-residual-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'a78b42ad4a8e0f5a083b023d798a0e89092727972431c685b3e997d3a263f359');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 88);

function compare(request) {
  return JSON.parse(compareAutomationComposerDraft(JSON.stringify(request)));
}

test('scheduled residual comparison preserves the native set contents and order', () => {
  for (const [name, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, name);
  }
});

test('scheduled residual frames accept bounded dates and counts only', () => {
  const request = ['android-scheduled-residual', false, false, 1, 2, [10, 11], [], [], [], [], [], []];
  assert.deepEqual(compare(request), [11]);
  for (const [index, value] of [
    [1, 'false'], [2, 0], [3, -1], [4, 2147483648], [5, Array(65).fill(10)],
    [6, ['10']], [7, [null]], [8, ['synthetic-id']], [9, [[10, 'synthetic-id']]],
    [10, [365241780472]], [11, [-365243219163]],
  ]) {
    const invalid = [...request];
    invalid[index] = value;
    assert.throws(() => compare(invalid));
  }
  assert.throws(() => compare([...request, []]));
});
