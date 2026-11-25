import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-android-scheduled-cadence-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '5433165c35cb583f160d5bdffab177b08fde64ca56cc0287b671f39317f9414a');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 111);

const bundle = text('../build/automation-composer-draft-host-conformance/automation-composer-draft-host.js');
const glue = text('../../../apps/android/typescript-host/src/main/js/automation-composer-draft-entry.js');
const scope = {};
runInNewContext(bundle + '\n' + glue, scope);
const host = scope.HealthMdDailyShadowHost.createControl();

function compare(frame, chunk = '') {
  return JSON.parse(host.execute(JSON.stringify(frame), chunk));
}

test('the bundled Android host calculates the native cadence boundaries', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), { ok: true, result: expected }, `${name} in ${zone}`);
  }
});

test('the bundled cadence host refuses out-of-scope or crossed civil days and recovers', () => {
  const valid = ['android-scheduled-cadence', 900, 10, 10, 'day', 1, 1, [null, [10, 900], [11, 1000]]];
  const code = 'automation_composer_draft_request_rejected';
  const rejected = { ok: false, error: { stage: 'host', code, message: code } };
  for (const [index, value] of [
    [1, 900.1], [1, 9e15], [2, 10.1], [3, 100_000_001], [4, 'hours'], [5, 0], [5, 2147483648],
    [6, 0], [6, 8], [7, [null, [10, 900]]], [7, [[9, 800], [10, 900], [11, 1000]]],
    [7, [null, [9, 900], [11, 1000]]], [7, [null, [10, 900], [12, 1000]]],
  ]) {
    const frame = [...valid];
    frame[index] = value;
    assert.deepEqual(compare(frame), rejected);
  }
  assert.deepEqual(compare([...valid, 'extra']), rejected);
  assert.deepEqual(compare(valid, 'unexpected chunk'), rejected);
  assert.deepEqual(compare(valid), { ok: true, result: [900, 1000] });
  assert.deepEqual(compare([valid[0], 899, ...valid.slice(2)]), { ok: true, result: [null, 900] });
});
