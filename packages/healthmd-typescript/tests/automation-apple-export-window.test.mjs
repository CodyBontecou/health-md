import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-apple-export-window-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '947be7e5b57fdd12c592fa37ef6e297db92285b7a49986c687dd83f1c6602559');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 175);

let callable;
let completed;
runInNewContext(text('../../../apps/apple/TypeScriptRegistryHost/HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js'), {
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

test('the packaged Apple callable selects the exact native fresh and catch-up export dates', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, `${name} in ${zone}`);
  }
});

test('the packaged Apple callable applies date bounds and rejects malformed or crossed civil-day input', () => {
  const tag = 'apple-export-window';
  const request = [tag, 'completed-day', 100, 200, 300, false, [100, 175, 250, 300]];
  assert.deepEqual(compare(request), [100, 175]);
  assert.deepEqual(compare([...request.slice(0, 5), true, request[6]]), [100, 175, 250, 300]);
  assert.deepEqual(compare([tag, 'completed-day', 100, null, 300, false, [100, 300]]), []);
  const catchUp = [tag, 'catch-up', 100, 300, 175, 250, [100, 175, 250, 300], [250, 300]];
  assert.deepEqual(compare(catchUp), [250, 300]);
  assert.deepEqual(compare([tag, 'catch-up', 100, 300, 300, null, [], []]), []);
  assert.deepEqual(compare([tag, 'today-refresh', 300]), [300]);
  for (const frame of [
    [...request, null],
    [...request.slice(0, 6), [175, 250]],
    [...request.slice(0, 6), [100, 175, 175]],
    [...request.slice(0, 6), Array.from({ length: 33 }, (_, index) => 100 + index)],
    [tag, 'completed-day', 100, 200, 300, 1, [100, 300]],
    [tag, 'today-refresh', 9e15],
    [tag, 'catch-up', 100, 90, 20, 30, [], []],
    [tag, 'catch-up', 100, 300, 175, 150, [], []],
    [tag, 'catch-up', 100, 300, 175, null, [], []],
    [tag, 'catch-up', 100, 300, 350, 400, [], []],
    [tag, 'catch-up', 100, 300, 175, 250, [], [180, 300]],
  ]) assert.equal(compare(frame), null);
});
