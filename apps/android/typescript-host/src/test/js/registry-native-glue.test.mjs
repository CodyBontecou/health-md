import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const glue = readFileSync(new URL('../../main/js/registry-native-glue.js', import.meta.url), 'utf8');
const bundle = readFileSync(new URL(
  '../../../../../../packages/healthmd-typescript/dist/registry-host.js', import.meta.url,
), 'utf8');

test('RN callable name and exact response forwarding match the Java adapter', () => {
  let callable;
  let registration;
  const received = [];
  const context = {
    RN$registerCallableModule(name, factory) { registration = name; callable = factory(); },
    nativeModuleProxy: {
      HealthMdRegistryResult: { complete(token, response) { received.push({ token, response }); } },
    },
  };
  runInNewContext(bundle + '\n' + glue, context);
  assert.equal(registration, 'RegistryCallable');
  const request = JSON.stringify({
    profile_id: 'apple_health_data_v8', registry_version: 1,
    registry_sha256: '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99',
  });
  const exact = context.HealthMdRegistryHost.execute(request);
  callable.execute('18446744073709551615', request);
  assert.equal(received[0].token, '18446744073709551615');
  assert.equal(received[0].response, exact);
  assert.equal(JSON.parse(exact).ok, true);
  callable.execute('next', 'invalid');
  assert.equal(received[1].token, 'next');
  assert.equal(received[1].response, context.HealthMdRegistryHost.execute('invalid'));
});


test('native logger is denied and sealed before callable registration', () => {
  let nativeWrites = 0;
  let registered = false;
  const context = {
    nativeLoggingHook() { nativeWrites++; },
    RN$registerCallableModule() {
      registered = true;
      assert.throws(() => context.nativeLoggingHook('private synthetic message', 1),
        /host_capability_unavailable/);
    },
  };
  runInNewContext(glue, context);
  assert.equal(registered, true);
  assert.equal(nativeWrites, 0);
  assert.equal(Reflect.set(context, 'nativeLoggingHook', () => { nativeWrites++; }), false);
  assert.equal(Reflect.deleteProperty(context, 'nativeLoggingHook'), false);
  assert.throws(() => context.nativeLoggingHook('private synthetic message', 1),
    /host_capability_unavailable/);
  assert.equal(nativeWrites, 0);
});

test('an unexpected immutable native logger fails initialization before registration', () => {
  let registered = false;
  const context = { RN$registerCallableModule() { registered = true; } };
  Object.defineProperty(context, 'nativeLoggingHook', {value() {}, writable: false, configurable: false});
  assert.throws(() => runInNewContext(glue, context), /Cannot redefine property/);
  assert.equal(registered, false);
});

test('response size and Unicode are checked before the native String bridge', () => {
  let value;
  let callable;
  let delivered;
  runInNewContext(glue, {
    RN$registerCallableModule(_name, factory) { callable = factory(); },
    HealthMdRegistryHost: {execute() { return value; }},
    nativeModuleProxy: {HealthMdRegistryResult: {complete(_token, response) { delivered = response; }}},
  });
  for (const invalid of ['x'.repeat(2 * 1024 * 1024 + 1), '😀'.repeat(524289), '\ud800', '\udc00', null, {}]) {
    value = invalid;
    callable.execute('bounded', '{}');
    assert.equal(delivered, null);
  }
  value = 'é'.repeat(1024 * 1024);
  callable.execute('boundary', '{}');
  assert.ok(delivered === value, 'exact maximum UTF-8 response was not preserved');
});
