import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DirectDevicesFailure, listDirectDevices, listUnorderedDirectDevices } from '../dist/operations/direct-devices.js';

const bytes = readFileSync(new URL('./fixtures/rust188-name-order-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), 'c8cbe3b20f870bd00bcb2e61e39f5ab0c9982e6bad708b2f69dec773fd37ed06');
const corpora = JSON.parse(bytes).corpora;
const owner = '11111111-1111-4111-8111-111111111111';
const privateText = 'synthetic-private-diagnostic-never-public';
function reply(names) {
  return { status: 'success', installationId: owner, sources: names.map((name, index) => ({
    installationId: owner, displayName: name, platform: index % 3 === 0 ? null : index % 3 === 1 ? 'ios' : 'android',
    pairedAtUtcSeconds: '2001-01-01T00:00:00Z',
    lastConnectedAtUtcSeconds: '2001-01-01T00:00:' + String(index).padStart(2, '0') + 'Z',
  })) };
}
function freeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

test('new unordered port validates once and reproduces all eight native source orders without changing the v1 contract', async () => {
  for (const corpus of corpora) {
    const raw = freeze(reply(corpus.input));
    const before = JSON.stringify(raw);
    let unorderedCalls = 0, oldCalls = 0;
    const result = await listUnorderedDirectDevices({
      async loadOwnerBoundUnorderedSources() { unorderedCalls++; return raw; },
      async loadOwnerBoundSources() { oldCalls++; throw Error(privateText); },
    });
    assert.equal(unorderedCalls, 1); assert.equal(oldCalls, 0);
    assert.equal(JSON.stringify(raw), before);
    assert.equal(result.installation_id, owner);
    assert.equal(result.schema, 'healthmd.direct_devices'); assert.equal(result.schema_version, 1);
    assert.deepEqual(result.devices.map(item => item.name), corpus.sorted.map(item => item.name));
    for (const [index, expected] of corpus.sorted.entries()) {
      const source = raw.sources[expected.input_ordinal];
      assert.deepEqual(result.devices[index], {
        installation_id: source.installationId, name: source.displayName,
        paired_at: source.pairedAtUtcSeconds, last_connected_at: source.lastConnectedAtUtcSeconds, platform: source.platform,
      });
      assert.notEqual(result.devices[index], source);
    }
    const v1 = await listDirectDevices({ async loadOwnerBoundSources() { oldCalls++; return raw; } });
    assert.deepEqual(v1.devices.map(item => item.name), corpus.input, 'v1 still preserves native supplied order');
    assert.equal(oldCalls, 1);
  }
});

test('new port preserves empty input, three typed reply failures and sanitized unknown callback exceptions', async () => {
  assert.deepEqual(await listUnorderedDirectDevices({ async loadOwnerBoundUnorderedSources() { return reply([]); } }), {
    schema: 'healthmd.direct_devices', schema_version: 1, installation_id: owner, devices: [],
  });
  for (const reason of ['direct_trust_invalid', 'direct_storage_unavailable', 'direct_storage_outcome_unknown']) {
    let calls = 0;
    await assert.rejects(listUnorderedDirectDevices({ async loadOwnerBoundUnorderedSources() { calls++; return { status: 'failure', reason }; } }), error => {
      assert.ok(error instanceof DirectDevicesFailure); assert.equal(error.code, reason); return true;
    });
    assert.equal(calls, 1);
  }
  for (const thrown of [Error(privateText), { code: 'direct_trust_invalid', message: privateText }, new DirectDevicesFailure('direct_trust_invalid')]) {
    let calls = 0;
    await assert.rejects(listUnorderedDirectDevices({ async loadOwnerBoundUnorderedSources() { calls++; throw thrown; } }), {
      code: 'direct_storage_unavailable', message: 'Native credential storage is unavailable.',
    });
    assert.equal(calls, 1);
  }
});

test('strict shared projection rejects malformed or secret-bearing unordered replies before sorting and never invokes native accessors', async () => {
  const changed = mutate => { const raw = reply(['Zulu', 'alpha']); mutate(raw); return raw; };
  let accessors = 0;
  const accessor = changed(raw => Object.defineProperty(raw.sources[1], 'displayName', { get() { accessors++; throw Error(privateText); } }));
  const sparse = changed(raw => { delete raw.sources[0]; });
  for (const raw of [
    null, {}, { status: 'failure', reason: 'unknown' }, { status: 'failure', reason: 'direct_trust_invalid', diagnostic: privateText },
    changed(raw => { raw.secret = privateText; }), changed(raw => { raw.sources[0].reconnectSecret = privateText; }),
    changed(raw => { raw.sources[0].displayName = '\ud800'; }), changed(raw => { raw.sources[0].displayName = ''; }),
    changed(raw => { raw.sources[0].platform = 'watch'; }), changed(raw => { raw.installationId = '00000000-0000-0000-0000-000000000000'; }),
    changed(raw => { raw.sources[1].lastConnectedAtUtcSeconds = '\udfff'; }), accessor, sparse,
    new Proxy({}, { getOwnPropertyDescriptor() { throw new DirectDevicesFailure('direct_trust_invalid'); } }),
  ]) {
    let calls = 0;
    await assert.rejects(listUnorderedDirectDevices({ async loadOwnerBoundUnorderedSources() { calls++; return raw; } }), error => {
      assert.ok(error instanceof DirectDevicesFailure); assert.equal(error.code, 'direct_storage_unavailable');
      assert.ok(!String(error).includes(privateText)); return true;
    });
    assert.equal(calls, 1);
  }
  assert.equal(accessors, 0);
});

test('sorted public metadata remains detached from the unordered native graph in both mutation directions', async () => {
  const raw = reply(['Zulu', 'alpha', 'ALPHA']);
  const result = await listUnorderedDirectDevices({ async loadOwnerBoundUnorderedSources() { return raw; } });
  assert.deepEqual(result.devices.map(item => item.name), ['alpha', 'ALPHA', 'Zulu']);
  raw.sources[1].displayName = privateText;
  raw.sources.reverse();
  assert.deepEqual(result.devices.map(item => item.name), ['alpha', 'ALPHA', 'Zulu']);
  result.devices[0].name = 'public-change'; result.devices.reverse();
  assert.deepEqual(raw.sources.map(source => source.displayName), ['ALPHA', privateText, 'Zulu']);
});
