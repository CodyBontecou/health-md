import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-android-scheduled-due-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '3b0ddc2cd72e8e1f3de8376a8530671742fe73d19461a573966605ab92a3a135');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 48);

const bundle = text('../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js');
const glue = text('../../../apps/android/typescript-host/src/main/js/automation-composer-draft-entry.js');
const scope = {};
runInNewContext(bundle + '\n' + glue, scope);
const host = scope.HealthMdDailyShadowHost.createControl();

function compare(frame, chunk = '') {
  return JSON.parse(host.execute(JSON.stringify(frame), chunk));
}

test('the bundled Android host selects the same scheduled work as the native owner', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), { ok: true, result: expected }, `${name} in ${zone}`);
  }
});

test('the bundled Android host rejects malformed occurrence facts and recovers', () => {
  const valid = ['android-scheduled-due', true, 10, 3, [900, 9], null, null, []];
  const code = 'automation_composer_draft_request_rejected';
  const rejected = { ok: false, error: { stage: 'host', code, message: code } };
  for (const [index, value] of [
    [1, 1], [2, 10.1], [3, 0], [3, 31], [4, [900]], [4, [900, 11]],
    [5, '900'], [6, Number.MAX_SAFE_INTEGER], [7, [null]],
    [7, Array(33).fill(['id', 900, [9], null])],
    [7, [['x'.repeat(129), 900, [9], null]]],
    [7, [['id', 900, Array(32).fill(9), null]]],
    [7, [['id', 900, [9.1], null]]],
  ]) {
    const frame = [...valid];
    frame[index] = value;
    assert.deepEqual(compare(frame), rejected);
  }
  assert.deepEqual(compare([...valid, 'extra']), rejected);
  assert.deepEqual(compare(valid, 'unexpected chunk'), rejected);
  assert.deepEqual(compare(valid), { ok: true, result: [900, [6, 7, 8], null, null] });
});
