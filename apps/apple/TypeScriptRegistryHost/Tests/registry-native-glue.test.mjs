import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const glue = readFileSync(new URL('../JavaScript/registry-native-glue.js', import.meta.url), 'utf8');
const bundle = readFileSync(process.env.HEALTHMD_REGISTRY_BUNDLE ??
  new URL('../../../../packages/healthmd-typescript/dist/registry-host.js', import.meta.url), 'utf8');

test('iOS callable glue preserves exact request, response and token without native-module access', () => {
  let callable;
  let registered;
  const received = [];
  const context = {
    RN$registerCallableModule(name, factory) { registered = name; callable = factory(); },
    __healthmdRegistryComplete(token, response) { received.push({ token, response }); },
  };
  runInNewContext(bundle + '\n' + glue, context);
  assert.equal(registered, 'RegistryCallable');
  const request = JSON.stringify({
    profile_id: 'apple_health_data_v8', registry_version: 1,
    registry_sha256: '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99',
  });
  callable.execute('18446744073709551615', request);
  assert.equal(received[0].token, '18446744073709551615');
  assert.equal(received[0].response, context.HealthMdRegistryHost.execute(request));
  assert.equal(JSON.parse(received[0].response).ok, true);
  callable.execute('next', 'invalid');
  assert.equal(received[1].token, 'next');
  assert.equal(received[1].response, context.HealthMdRegistryHost.execute('invalid'));
  assert.equal(context.nativeModuleProxy, undefined);
});

test('glue is a fixed dispatch and never evaluates request text', () => {
  const calls = [];
  let callable;
  const request = 'throw new Error("private rejected source")';
  const response = '{"ok":false,"error":{"code":"invalid_request","message":"registry request is invalid"}}';
  runInNewContext(glue, {
    RN$registerCallableModule(_name, factory) { callable = factory(); },
    HealthMdRegistryHost: { execute(value) { calls.push(value); return response; } },
    __healthmdRegistryComplete(token, value) { calls.push({ token, value }); },
  });
  callable.execute('fixed-token', request);
  assert.equal(calls[0], request);
  assert.deepEqual(calls[1], { token: 'fixed-token', value: response });
});

test('the separate iOS Apple v8 callable returns only the token and exact bytes or a null refusal', async () => {
  const fixture = JSON.parse(readFileSync(new URL(
    '../HostConformance/Fixtures/apple-v8-daily-json-shadow-oracle-v1.json', import.meta.url,
  )));
  const packaged = readFileSync(new URL(
    '../HostConformance/Fixtures/healthmd-apple-v8-daily-json.ios.js', import.meta.url,
  ), 'utf8');
  let callable;
  let complete;
  const nativeHost = {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleV8DailyJsonCallable');
      callable = factory();
    },
    __healthmdAppleV8DailyJsonComplete(token, value) { complete({ token, value }); },
  };
  runInNewContext(packaged, nativeHost);
  function invoke(token, request) {
    return new Promise(resolve => {
      complete = resolve;
      callable.execute(token, request);
    });
  }
  const request = JSON.stringify(fixture.request);
  assert.equal(Buffer.byteLength(request), fixture.request_bytes);
  const expected = Buffer.from(fixture.expected.content_base64, 'base64').toString('utf8');
  assert.deepEqual(await invoke('first', request), { token: 'first', value: expected });
  assert.deepEqual(await invoke('invalid', '{'), { token: 'invalid', value: null });
  assert.deepEqual(await invoke('next', request), { token: 'next', value: expected });
  assert.equal(nativeHost.HealthMdRegistryHost, undefined);
  assert.equal(nativeHost.nativeModuleProxy, undefined);
});
