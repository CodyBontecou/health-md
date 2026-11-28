import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const packageRoot = new URL('../../Packages/HealthMdJavaScriptHost/', import.meta.url);
const bundle = readFileSync(new URL('Sources/HealthMdJavaScriptHost/Resources/apple-v11-daily-json-plan-host.js', packageRoot), 'utf8');
const glue = readFileSync(new URL('../JavaScript/apple-v11-daily-native-glue.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL('Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-daily-formats-oracle-v1.json', packageRoot));

function driver({ rejectHash = false } = {}) {
  const token = 'native-daily-test';
  let callable;
  let response;
  let completions = 0;
  let offers = 0;
  const context = vm.createContext({
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleV11DailyCallable');
      callable = factory();
    },
    __healthmdAppleV11DailyHash(actualToken, hex) {
      assert.equal(actualToken, token);
      assert.match(hex, /^(?:[0-9a-f]{2})+$/u);
      offers += 1;
      return rejectHash ? null : createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
    },
    __healthmdAppleV11DailyComplete(actualToken, actualResponse) {
      assert.equal(actualToken, token);
      response = actualResponse;
      completions += 1;
    },
  });
  vm.runInContext(bundle + glue, context);
  return async request => {
    completions = offers = 0;
    await callable.execute(token, request);
    assert.equal(completions, 1);
    return { response, offers };
  };
}

test('the daily RN callable returns the exact Rust plans and uses two native hash offers per artifact', async () => {
  assert.equal(createHash('sha256').update(fixture).digest('hex'),
    '87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2');
  const execute = driver();
  for (const { name, request_utf8, native } of JSON.parse(fixture).cases) {
    const { response, offers } = await execute(request_utf8);
    assert.deepEqual(JSON.parse(response), native, name);
    assert.equal(offers, native.items.length * 2, name);
  }
});

test('the daily RN callable distinguishes refusal before hashing from a driver failure', async () => {
  assert.deepEqual(await driver()('{}'), { response: null, offers: 0 });
  const { request_utf8 } = JSON.parse(fixture).cases[0];
  assert.deepEqual(await driver({ rejectHash: true })(request_utf8), { response: undefined, offers: 1 });
});
