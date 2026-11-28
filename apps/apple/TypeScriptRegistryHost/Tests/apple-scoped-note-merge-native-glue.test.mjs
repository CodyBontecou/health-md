import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const resource = new URL('../../Packages/HealthMdJavaScriptHost/Sources/HealthMdJavaScriptHost/Resources/apple-scoped-note-merge-host.js', import.meta.url);
const glue = new URL('../JavaScript/apple-scoped-note-merge-native-glue.js', import.meta.url);
const fixture = new URL('../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-scoped-note-merge-native-v1.json', import.meta.url);

test('scoped note merge callable returns exact text or a single opaque refusal', () => {
  const results = [];
  let callable;
  runInNewContext(readFileSync(resource, 'utf8') + readFileSync(glue, 'utf8'), {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleScopedNoteMergeCallable');
      callable = factory();
    },
    __healthmdAppleScopedNoteMergeComplete: (...args) => results.push(args),
  });
  const witnesses = JSON.parse(readFileSync(fixture, 'utf8'));
  assert.equal(witnesses.length, 32);
  for (const { name, input, expected } of witnesses) {
    callable.execute(name, JSON.stringify(input));
    assert.deepEqual(results.splice(0), [[name, expected]]);
  }
  for (const request of [null, '{', '[]', 'null', '{"patch":"fixture"}', ' '.repeat(16 * 1024 * 1024 + 1)]) {
    callable.execute('refused', request);
    assert.deepEqual(results.splice(0), [['refused', null]]);
  }
});
