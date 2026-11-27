import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const operation = 'android_v6_aggregate_preview_shadow';
const finish = command('finishWakeDateV6Aggregate');
const read = command('readArtifact', { index: 0, offsetDecimal: '0', maximumBytes: 32 });
const configurationKind = 'render_configuration';
const batchKind = 'render_batch';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

const rawFixture = readFileSync(new URL('./fixtures/android-v6-wake-date-preview-broad-aggregate-replay-v1.json', import.meta.url));
assert.equal(rawFixture.length, 364747);
assert.equal(digest(rawFixture), '8d98e3828c8ee5daed1c733f37f55a41e3c684c079106f23d531e25e805701a1');
const fixture = JSON.parse(rawFixture);
assert.equal(fixture.schema, 'healthmd.android_v6_wake_date_preview_broad_aggregate_replay');
assert.equal(fixture.schema_version, 1);
assert.equal(fixture.origin.sha256, 'f70c10c884a97a16639f437b819e3b6de9c2f55657581a4d3d7a90a94aa4ab18');
assert.equal(fixture.registry_sha256, fixture.pin.registry_sha256);

const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);

async function withControl(body, customizePorts = ports => ports) {
  const host = createShadowTestPorts();
  const control = context.HealthMdDailyShadowHost.createControl(customizePorts(host.ports));
  try {
    await body(control, host);
  } finally {
    await dispose(control, host);
  }
}

async function load(control, row) {
  assert.equal(row.render_batches_utf8.length, 1, row.id);
  assert.equal(await upload(control, configurationKind, row.render_configuration_utf8, 0, 257), null);
  assert.equal(await upload(control, batchKind, row.render_batches_utf8[0], 0, 2047), null);
}

test('packaged aggregate renderer matches all native v6 plans and streamed artifact bytes', async () => {
  assert.equal(fixture.cases.length, 13);
  let count = 0;
  for (const row of fixture.cases) {
    await withControl(async control => {
      await open(control, operation);
      await load(control, row);
      assert.equal(digest(row.rust_aggregate_plan_utf8), row.rust_aggregate_plan_sha256, row.id);
      assert.equal(row.rust_aggregate_plan_sha256, row.public_plan_sha256, row.id);
      assert.equal(row.aggregate_equals_public_plan, true, row.id);
      const expected = JSON.parse(row.rust_aggregate_plan_utf8);
      const { items, ...header } = expected;
      const descriptors = items.map(({ content_base64, ...item }) => item);
      assert.deepEqual(await success(control, finish), { plan: { ...header, items: descriptors } }, row.id);
      for (const [index, item] of items.entries()) {
        const bytes = await readAll(control, 'readArtifact', {
          byteCountDecimal: String(item.byte_count),
          sha256: item.sha256,
        }, { index }, 223);
        assert.equal(bytes.toString('base64'), item.content_base64, `${row.id} artifact ${index}`);
        count++;
      }
    });
  }
  assert.equal(count, 52);
});

test('packaged aggregate renderer closes upload, plan, and artifact-read sequencing', async () => {
  const row = fixture.cases[0];
  const config = Buffer.from(row.render_configuration_utf8);
  const request = (kind, ordinal = '0', size = config.length) => command('beginInput', {
    kind, ordinalDecimal: ordinal, byteCountDecimal: String(size), sha256: digest(config),
  });
  await withControl(async control => {
    await failure(control, finish, 'host_sequence_invalid');
    await open(control, operation);
    await failure(control, command('open', { operation }), 'host_sequence_invalid');
    await failure(control, request(batchKind), 'host_sequence_invalid');
    await failure(control, request('semantic_configuration'), 'host_sequence_invalid');
    await failure(control, request(configurationKind, '1'), 'host_sequence_invalid');
    await failure(control, request(configurationKind, '0', 262145), 'host_limit_exceeded');
    await failure(control, request(configurationKind, '0', 0), 'host_sequence_invalid');
    await failure(control, finish, 'host_sequence_invalid');
    await failure(control, read, 'host_sequence_invalid');

    const incomplete = await begin(control, configurationKind, config);
    await append(control, incomplete, 0, config.subarray(0, 5));
    await failure(control, command('commitInput', { upload: incomplete }), 'host_sequence_invalid');
    assert.equal(await success(control, command('abortInput', { upload: incomplete })), null);
    const wrongDigest = await begin(control, configurationKind, config, 0, '0'.repeat(64));
    await append(control, wrongDigest, 0, config);
    await failure(control, command('commitInput', { upload: wrongDigest }), 'host_digest_mismatch');

    await upload(control, configurationKind, config);
    await failure(control, request(configurationKind), 'host_sequence_invalid');
    await failure(control, request(batchKind, '1'), 'host_sequence_invalid');
    await failure(control, request(batchKind, '0', 65537), 'host_limit_exceeded');
    await failure(control, finish, 'host_sequence_invalid');
    await upload(control, batchKind, row.render_batches_utf8[0]);
    await failure(control, request(batchKind), 'host_sequence_invalid');
    await failure(control, read, 'host_sequence_invalid');
    const { plan } = await success(control, finish);
    await failure(control, finish, 'host_sequence_invalid');
    await failure(control, command('finishPlan'), 'host_sequence_invalid');
    await failure(control, command('readArtifact', { index: plan.items.length, offsetDecimal: '0', maximumBytes: 1 }), 'host_sequence_invalid');
    await failure(control, command('readArtifact', { index: 0, offsetDecimal: String(plan.items[0].byte_count + 1), maximumBytes: 1 }), 'host_sequence_invalid');
  });
});

test('packaged aggregate renderer refuses mismatched native frame identities', async () => {
  const [first, other] = fixture.cases;
  assert.notEqual(first.session_id, other.session_id);
  await withControl(async control => {
    await open(control, operation);
    await upload(control, configurationKind, first.render_configuration_utf8);
    await upload(control, batchKind, other.render_batches_utf8[0]);
    await failure(control, finish, 'host_sequence_invalid');
    await failure(control, read, 'host_sequence_invalid');
  });
});

test('packaged aggregate cancellation prevents publishing and releases private handles', async () => {
  await withControl(async (control, host) => {
    const row = fixture.cases[0];
    await open(control, operation);
    await upload(control, configurationKind, row.render_configuration_utf8);
    const batch = Buffer.from(row.render_batches_utf8[0]);
    const token = await begin(control, batchKind, batch);
    await append(control, token, 0, batch.subarray(0, 5));
    assert.equal(host.inspection().hashCount, 1);
    assert.equal(await success(control, command('cancelSession')), null);
    await failure(control, finish, 'host_cancelled');
    assert.equal(host.inspection().hashCount, 0);
    assert.equal(host.inspection().spools.length, 0);
    await failure(control, read, 'host_disposed');
  });
});

test('packaged aggregate cancellation can interrupt parsing a committed render batch', async () => {
  const row = fixture.cases.find(sample => sample.id === 'mixed-native-fields');
  const input = Buffer.from(row.render_batches_utf8[0]);
  // Legal trailing JSON whitespace reaches the parser's first yield at the frame cap.
  const batch = Buffer.concat([input, Buffer.alloc(65536 - input.length, 0x20)]);
  let active;
  let yields = 0;
  await withControl(async (control, host) => {
    active = control;
    await open(control, operation);
    assert.equal(await upload(control, configurationKind, row.render_configuration_utf8), null);
    assert.equal(await upload(control, batchKind, batch), null);
    await failure(control, finish, 'host_cancelled');
    assert.equal(yields, 1);
    assert.equal(host.inspection().hashCount, 0);
    assert.equal(host.inspection().spools.length, 0);
    await failure(control, read, 'host_disposed');
  }, ports => ({
    ...ports,
    async yieldToHost() {
      yields++;
      active.cancel();
      await ports.yieldToHost();
    },
  }));
});
