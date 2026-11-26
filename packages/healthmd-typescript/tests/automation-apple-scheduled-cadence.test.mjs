import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-apple-scheduled-cadence-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '06593f6714c344eebb8fc2adfcc7533021a9aa68a73c5fc2d0b45901ace5a1b3');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 177);

const asset = text('../../../apps/apple/TypeScriptRegistryHost/HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js');
let callable;
let completed;
runInNewContext(asset, {
  RN$registerCallableModule(name, create) {
    assert.equal(name, 'ComposerDraftCallable');
    callable = create();
  },
  __healthmdComposerDraftComplete(token, result) {
    assert.equal(token, 'synthetic');
    completed = result;
  },
});

function compare(request) {
  completed = undefined;
  callable.execute('synthetic', JSON.stringify(request));
  assert.notEqual(completed, undefined);
  return completed === null ? null : JSON.parse(completed);
}

test('the packaged Apple callable matches Foundation latest and next recurrence boundaries', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, `${name} in ${zone}`);
  }
});

test('the packaged Apple cadence callable refuses crossed offsets and preserves unresolved-calendar outcomes', () => {
  const rows = [[-1, 900, true], [0, 1000, true], [0, 1000, true], [1, 1100, true]];
  const good = ['apple-scheduled-cadence', 1000, ['daily'], rows];
  for (const basis of [['daily', null], ['weekly', 0, 3], ['custom', 3, 0, false],
    ['custom', -1, 2, false], ['custom', 5, 2, false], ['custom', 1, 2556, false]]) {
    assert.equal(compare([good[0], good[1], basis, rows]), null);
  }
  assert.equal(compare([...good, 'extra']), null);
  assert.equal(compare([good[0], 9e15, good[2], rows]), null);
  assert.equal(compare([...good.slice(0, 3), [[-1, 900, true], [1, 1000, true], ...rows.slice(2)]]), null);
  assert.equal(compare([...good.slice(0, 3), [[-1, '900', true], ...rows.slice(1)]]), null);
  assert.deepEqual(compare(good), [1000, 1100]);
  assert.deepEqual(compare([good[0], 999, good[2], rows]), [900, 1000]);
  assert.deepEqual(compare([...good.slice(0, 3), [rows[0], [0, null, false], ...rows.slice(2)]]), [null, 1100]);
  assert.deepEqual(compare([...good.slice(0, 3), [...rows.slice(0, 3), [1, 1100, false]]]), [1000, null]);
});
