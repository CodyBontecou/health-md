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
