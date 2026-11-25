import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function text(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

const fixture = text('./fixtures/automation-apple-scheduled-due-native-v1.json');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '6c96778081a73f1c814c09c8199057b1839625bd28021ff3bcc9b779ba74793f');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 96);

const packageAsset = text('../../../apps/apple/TypeScriptRegistryHost/HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js');
let callable;
let completion;
runInNewContext(packageAsset, {
  RN$registerCallableModule(name, create) {
    assert.equal(name, 'ComposerDraftCallable');
    callable = create();
  },
  __healthmdComposerDraftComplete(token, result) {
    completion = { token, result };
  },
});

function compare(frame) {
  const token = 'synthetic';
  completion = undefined;
  callable.execute(token, JSON.stringify(frame));
  assert.equal(completion.token, token);
  return completion.result === null ? null : JSON.parse(completion.result);
}

test('the packaged Apple callable matches the same legacy and profile choices as the native scheduler', () => {
  for (const [name, zone, request, expected] of cases) {
    assert.deepEqual(compare(request), expected, `${request[1]} ${name} in ${zone}`);
  }
});

test('the packaged Apple callable refuses malformed facts and preserves independent admission fences', () => {
  const valid = ['apple-scheduled-due', 'profile', true, true, 100, null, null, null, [90, true, true], [90, true]];
  for (const [index, value] of [
    [1, 'android'], [2, 1], [3, 0], [4, '100'], [5, []], [6, {}], [7, 9e15], [8, [90, true]],
    [8, [90, 1, true]], [9, [90, true, true]], [9, [90, 'today']],
  ]) {
    const frame = [...valid];
    frame[index] = value;
    assert.equal(compare(frame), null);
  }
  assert.equal(compare([...valid, 'extra']), null);
  assert.equal(compare(['apple-scheduled-due', 'legacy', ...valid.slice(2, 6), 90, ...valid.slice(7)]), null);
  assert.deepEqual(compare(valid), [['completed-day', 90], ['today-refresh', 90]]);
  assert.deepEqual(compare([...valid.slice(0, 8), [90, true, false], [90, true]]), [['today-refresh', 90]]);
  assert.deepEqual(compare([...valid.slice(0, 8), [110, true, true], [90, false]]), []);
});
