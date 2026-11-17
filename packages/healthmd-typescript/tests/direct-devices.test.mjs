import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DirectDevicesFailure, listDirectDevices } from '../dist/operations/direct-devices.js';

const bytes = readFileSync(new URL('./fixtures/desktop-direct-devices-rust-v1.json', import.meta.url));
assert.equal(bytes.length, 31459);
assert.equal(createHash('sha256').update(bytes).digest('hex'), '95b432b1941e7ea2f12f079abdf5afc8ac28fce8ac7814976dbaa46c548db895');
const fixture = JSON.parse(bytes);
const cases = fixture.cases.filter(item => Object.hasOwn(item, 'native_reply'));
assert.equal(fixture.cases.length, 22);
assert.equal(cases.length, 20, 'Two parser-rejection transcripts belong to the installed host grammar');
const base = cases.find(item => item.case_id === 'mixed-platforms').native_reply;
const secret = 'synthetic-private-credential-never-public';
function frozen(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}
async function unavailable(reply) {
  let calls = 0;
  await assert.rejects(listDirectDevices({ async loadOwnerBoundSources() { calls++; return reply; } }), error => {
    assert.ok(error instanceof DirectDevicesFailure);
    assert.equal(error.code, 'direct_storage_unavailable');
    assert.ok(!String(error).includes(secret));
    assert.deepEqual(Object.keys(error).sort(), ['code', 'name']);
    return true;
  });
  assert.equal(calls, 1);
}

test('all twenty native CLI reply cases preserve the exact public device document or owning failure code with one call', async () => {
  for (const item of cases) {
    const reply = frozen(structuredClone(item.native_reply));
    const before = JSON.stringify(reply);
    let calls = 0;
    const port = { async loadOwnerBoundSources() { calls++; return reply; } };
    const expected = JSON.parse(item.stdout_utf8);
    if (item.exit === 0) {
      const actual = await listDirectDevices(port);
      assert.deepEqual(actual, expected, item.case_id);
      assert.equal(actual.devices.length, reply.sources.length);
    } else {
      await assert.rejects(listDirectDevices(port), error => {
        assert.ok(error instanceof DirectDevicesFailure);
        assert.equal(error.code, expected.error, item.case_id);
        assert.equal(error.code, reply.reason);
        return true;
      });
    }
    assert.equal(calls, 1, item.case_id);
    assert.equal(JSON.stringify(reply), before, 'Native-owned objects remain unchanged');
  }
});

test('strict reply shape rejects extra secret fields, wrong discriminators, unknown reasons and invalid field types', async () => {
  const changed = mutate => { const reply = structuredClone(base); mutate(reply); return reply; };
  for (const reply of [
    null, [], {}, { status: 'other', diagnostic: secret },
    { status: 'failure', reason: 'unknown', diagnostic: secret },
    { status: 'failure', reason: 'unknown' },
    { status: 'failure', reason: 'direct_trust_invalid', secret },
    changed(r => { r.secret = secret; }),
    changed(r => { r.sources[0].credential = secret; }),
    changed(r => { delete r.installationId; }),
    changed(r => { r.sources = {}; }),
    changed(r => { r.sources[0].platform = 'macos'; }),
    changed(r => { delete r.sources[0].platform; }),
    changed(r => { r.sources[0].pairedAtUtcSeconds = 0; }),
    changed(r => { r.sources[0].lastConnectedAtUtcSeconds = null; }),
    changed(r => { r.sources[0].displayName = ''; }),
    changed(r => { r.sources[0].pairedAtUtcSeconds = ''; }),
    changed(r => { r.sources[0].lastConnectedAtUtcSeconds = ''; }),
    changed(r => { r.sources[0].displayName = '\ud800'; }),
    changed(r => { r.sources[0].displayName = 'x\udfff'; }),
    changed(r => { r.sources[0].pairedAtUtcSeconds = '\ud800'; }),
    changed(r => { r.sources[0].lastConnectedAtUtcSeconds = '\udfff'; }),
    changed(r => { r.sources[0].installationId = '00000000-0000-0000-0000-000000000000'; }),
    changed(r => { r.installationId = r.installationId.toUpperCase().replace('11111111', 'ABCDEFAB'); }),
    changed(r => { r.installationId = 'not-an-installation-id'; }),
  ]) await unavailable(reply);
});

test('accessors, inherited fields, symbols, sparse arrays and exceptional proxies cannot expose native diagnostics or impersonate failures', async () => {
  let getterCalls = 0;
  const accessor = structuredClone(base);
  Object.defineProperty(accessor.sources[0], 'displayName', { get() { getterCalls++; throw Error(secret); } });
  await unavailable(accessor);
  const status = structuredClone(base);
  Object.defineProperty(status, 'status', { get() { getterCalls++; throw Error(secret); } });
  await unavailable(status);
  const element = structuredClone(base);
  Object.defineProperty(element.sources, '0', { get() { getterCalls++; throw Error(secret); } });
  await unavailable(element);
  assert.equal(getterCalls, 0);
  await unavailable(Object.create(base));
  const symbol = structuredClone(base); symbol[Symbol('private')] = secret;
  await unavailable(symbol);
  const sparse = structuredClone(base); delete sparse.sources[0];
  await unavailable(sparse);
  const augmented = structuredClone(base); augmented.sources.secret = secret;
  await unavailable(augmented);
  await unavailable(new Proxy({}, { getOwnPropertyDescriptor() { throw new DirectDevicesFailure('direct_trust_invalid'); } }));
});

test('unknown callback exceptions are sanitized even when shaped like a typed native failure', async () => {
  for (const thrown of [Error(secret), secret, { code: 'direct_trust_invalid', message: secret }, new DirectDevicesFailure('direct_storage_outcome_unknown')]) {
    let calls = 0;
    await assert.rejects(listDirectDevices({ async loadOwnerBoundSources() { calls++; throw thrown; } }), {
      code: 'direct_storage_unavailable', message: 'Native credential storage is unavailable.',
    });
    assert.equal(calls, 1);
  }
});

test('native order, duplicate IDs, equal owner IDs, arbitrary UUID versions and unbounded scalar names remain intact', async () => {
  const reply = structuredClone(base);
  const anyVersion = '12345678-1234-0234-0234-123456789abc';
  reply.installationId = anyVersion;
  const source = { ...reply.sources[0], installationId: anyVersion, displayName: '\0\n\t\x7f' + 'x'.repeat(70000) + '🩺',
    pairedAtUtcSeconds: 'native-owned opaque clock', lastConnectedAtUtcSeconds: 'another native-owned clock' };
  reply.sources = [{ ...source, displayName: 'Zulu' }, source, { ...source, displayName: 'alpha' }];
  const result = await listDirectDevices({ async loadOwnerBoundSources() { return frozen(reply); } });
  assert.deepEqual(result.devices.map(item => item.name), reply.sources.map(item => item.displayName));
  assert.deepEqual(result.devices.map(item => item.installation_id), [anyVersion, anyVersion, anyVersion]);
  assert.equal(result.installation_id, anyVersion);
  assert.equal(result.devices[1].paired_at, source.pairedAtUtcSeconds);
  assert.equal(result.devices[1].last_connected_at, source.lastConnectedAtUtcSeconds);
});

test('the projected graph is detached from native ownership in both mutation directions', async () => {
  const reply = structuredClone(base);
  const original = structuredClone(reply);
  const result = await listDirectDevices({ async loadOwnerBoundSources() { return reply; } });
  reply.installationId = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  reply.sources[0].displayName = secret;
  reply.sources.reverse();
  assert.equal(result.installation_id, original.installationId);
  assert.deepEqual(result.devices.map(item => item.name), original.sources.map(item => item.displayName));
  const second = await listDirectDevices({ async loadOwnerBoundSources() { return original; } });
  second.devices[0].name = 'caller-owned-change';
  second.devices.push({ ...second.devices[0] });
  assert.equal(original.sources[0].displayName, base.sources[0].displayName);
  assert.equal(original.sources.length, base.sources.length);
});
