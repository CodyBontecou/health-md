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

test('the packaged iOS Shared Setup callable frames the Apple preview and clears rejected input', async () => {
  const fixtures = new URL('../HostConformance/Fixtures/', import.meta.url);
  const packaged = readFileSync(new URL('healthmd-shared-setup-preview.ios.js', fixtures), 'utf8');
  const source = readFileSync(new URL('android-shared-setup-v2.json', fixtures));
  let callable;
  let completed;
  const host = {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'SharedSetupPreviewCallable');
      callable = factory();
    },
    __healthmdSharedSetupPreviewComplete(token, response) {
      completed = {token, response};
    },
  };
  runInNewContext(packaged, host);
  const send = async (fields) => {
    const request = JSON.stringify({operation: 'preview', ...fields});
    assert.ok(Buffer.byteLength(request) <= 4096);
    await callable.execute('fixture-token', request);
    assert.equal(completed.token, 'fixture-token');
    return JSON.parse(completed.response)?.result ?? null;
  };
  assert.deepEqual(await send({phase: 'open', length: source.length}), {ok: true});
  for (let offset = 0; offset < source.length; offset += 2048) {
    const chunk = source.subarray(offset, offset + 2048).toString('base64');
    assert.deepEqual(await send({phase: 'append', offset, chunk}), {ok: true});
  }
  assert.deepEqual(await send({phase: 'finish', target: 'android'}),
    {ok: true, activeBundleId: 'profile-002', profileCount: 2});
  assert.deepEqual((await send({phase: 'profile', index: 1})).unavailableMetricIds, ['android.hrv_rmssd']);
  assert.equal(await send({phase: 'open', chunk: 123}), null);
  assert.deepEqual(await send({phase: 'profile', index: 1}), {ok: false, reason: 'invalid_request'});
  assert.deepEqual(await send({operation: 'apply'}), {ok: false, reason: 'invalid_request'});
  assert.equal(host.HealthMdSharedSetupCandidateHost, undefined);
  assert.equal(host.nativeModuleProxy, undefined);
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

test('packaged iOS overlap callable preserves the native projection and survives rejection', () => {
  const fixtures = new URL('../HostConformance/Fixtures/', import.meta.url);
  const bundle = readFileSync(new URL('healthmd-profile-overlap.ios.js', fixtures), 'utf8');
  const cases = JSON.parse(readFileSync(new URL('apple-profile-overlap-native-projection-v1.json', fixtures)));
  let callable;
  const received = [];
  runInNewContext(bundle, {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'ProfileOverlapCallable');
      callable = factory();
    },
    __healthmdProfileOverlapComplete(token, response) { received.push([token, response]); },
  });
  assert.equal(cases.length, 4);
  callable.execute('invalid', '[{"profileKey":0,"destinationKey":"synthetic-root","formats":[]}]');
  for (const entry of cases) {
    callable.execute(entry.case, JSON.stringify(entry.input));
  }
  assert.deepEqual(received, [['invalid', null], ...cases.map(entry => [entry.case, JSON.stringify(entry.expected)])]);
});

test('packaged iOS composer callable preserves native draft frames after a refused request', () => {
  const fixtures = new URL('../HostConformance/Fixtures/', import.meta.url);
  const bundle = readFileSync(new URL('healthmd-automation-composer-draft.ios.js', fixtures), 'utf8');
  const cases = JSON.parse(readFileSync(new URL('automation-composer-draft-native-transitions-v1.json', fixtures)));
  let callable;
  const received = [];
  runInNewContext(bundle, {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'ComposerDraftCallable');
      callable = factory();
    },
    __healthmdComposerDraftComplete(token, response) { received.push([token, response]); },
  });
  assert.equal(cases.length, 10);
  callable.execute('invalid', '[[[0,true],[0,false]],null,1,false]');
  for (const [index, [input]] of cases.entries()) callable.execute(index, JSON.stringify(input));
  assert.deepEqual(received, [['invalid', null], ...cases.map(([, output], index) => [index, JSON.stringify(output)])]);
});

test('packaged iOS composer callable compares native Today Refresh frames', () => {
  const bundle = readFileSync(new URL(
    '../HostConformance/Fixtures/healthmd-automation-composer-draft.ios.js', import.meta.url), 'utf8');
  const { cases } = JSON.parse(readFileSync(new URL(
    '../../../../packages/healthmd-typescript/tests/fixtures/automation-refresh-occurrence-native-v1.json', import.meta.url)));
  let callable;
  const received = [];
  runInNewContext(bundle, {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'ComposerDraftCallable');
      callable = factory();
    },
    __healthmdComposerDraftComplete(token, response) { received.push([token, response]); },
  });
  callable.execute('invalid', '["refresh-occurrence",[10,1439,30,true,true,null,null],[],100]');
  assert.equal(cases.length, 90);
  for (const [index, [, , , input, , tomorrow, today]] of cases.entries()) {
    const active = input[3] && input[4];
    callable.execute(index, JSON.stringify(['refresh-occurrence', input, active ? today : [], active ? tomorrow : null]));
  }
  assert.deepEqual(received, [['invalid', null], ...cases.map(([, , , , expected], index) => [index, JSON.stringify(expected)])]);
});
