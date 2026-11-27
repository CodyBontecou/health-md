import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const oracle = JSON.parse(readFileSync(new URL('./fixtures/android-v6-wake-date-preview-json-oracle-v1.json', import.meta.url)));
const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const control = '{"version":1,"op":"planWakeDateV6Preview"}';
const dispose = '{"version":1,"op":"disposeSession"}';
const chunk = input => Buffer.from(JSON.stringify(input)).toString('base64');
const digest = value => createHash('sha256').update(value).digest('hex');
const okDispose = '{"ok":true,"result":null}';

const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);

function instance(ports) {
  return context.HealthMdDailyShadowHost.createControl(ports);
}

function planBytes(response) {
  assert.equal(response.ok, true);
  assert.deepEqual(Object.keys(response.result), ['plan', 'chunkBase64']);
  const { plan, chunkBase64 } = response.result;
  const [{ byte_count, sha256, ...fields }] = plan.items;
  const bytes = Buffer.from(chunkBase64, 'base64');
  assert.equal(bytes.toString('base64'), chunkBase64);
  assert.equal(byte_count, bytes.length);
  assert.equal(digest(bytes), sha256);
  return JSON.stringify({ ...plan, items: [{ ...fields, content_base64: chunkBase64, byte_count, sha256 }] });
}

test('the bundled v6 controller matches the actual byte-exact native preview and then retires', async () => {
  const host = createShadowTestPorts();
  try {
    const client = instance(host.ports);
    const input = chunk(oracle.typed_request);
    const reply = await client.execute(control, input);
    const raw = planBytes(JSON.parse(reply));
    assert.equal(Buffer.byteLength(raw), 1551);
    assert.equal(raw, oracle.public_plan_utf8);
    assert.equal(digest(raw), '4f713db6ea342c208b748b37cc30ff94a38c964fd70011c16d05b376c15ec2e7');
    assert.equal(JSON.parse(await client.execute(control, input)).error.code, 'host_sequence_invalid');
    assert.equal(await client.execute(dispose, ''), okDispose);
    assert.equal(JSON.parse(await client.execute(control, input)).error.code, 'host_disposed');
  } finally {
    await host.dispose();
  }
});

test('the packaged v6 host preserves every native summary scalar and its absence', async () => {
  const fixture = readFileSync(new URL('./fixtures/android-v6-wake-date-preview-scalar-oracle-v1.json', import.meta.url));
  assert.equal(digest(fixture), '1c75a03d989dbdd358fc51bf1bee5f2a127d5dcbcdd16e865749e0f696720f76');
  const { cases } = JSON.parse(fixture);
  assert.equal(cases.length, 8);
  for (const sample of cases) {
    const host = createShadowTestPorts();
    try {
      const client = instance(host.ports);
      const input = chunk({
        ...oracle.typed_request, interface_version: 2,
        owner_date: sample.owner_date, request_id: sample.request_id, session_id: sample.session_id,
        ...(sample.accepted_facts ?? sample.source_facts),
      });
      const reply = JSON.parse(await client.execute(control, input));
      if (sample.public_plan_utf8 === null) {
        assert.equal(sample.preview_day_omitted, true);
        assert.equal(reply.error.code, 'host_sequence_invalid');
      } else {
        assert.equal(planBytes(reply), sample.public_plan_utf8, sample.id);
        assert.equal(Buffer.from(reply.result.chunkBase64, 'base64').toString(),
          sample.public_body_utf8, sample.id);
      }
      assert.equal(await client.execute(dispose, ''), okDispose);
    } finally {
      await host.dispose();
    }
  }
});

test('the preview frame keeps long valid owner identities and their exact content-bound digest', async () => {
  const host = createShadowTestPorts();
  try {
    const client = instance(host.ports);
    const request = { ...oracle.typed_request, request_id: '"'.repeat(128), session_id: '"'.repeat(128), steps: 2147483647 };
    const reply = await client.execute(control, chunk(request));
    assert.ok(Buffer.byteLength(reply) > 2048);
    assert.ok(Buffer.byteLength(reply) <= 3072);
    const plan = JSON.parse(planBytes(JSON.parse(reply)));
    assert.equal(plan.request_id, request.request_id);
    assert.equal(plan.session_id, request.session_id);
    const old = JSON.parse(oracle.public_plan_utf8);
    const oldBody = Buffer.from(old.items[0].content_base64, 'base64').toString();
    const expected = oldBody.replace('"steps": 1234', '"steps": 2147483647');
    assert.equal(Buffer.from(plan.items[0].content_base64, 'base64').toString(), expected);
    assert.equal(plan.items[0].sha256, digest(expected));
    assert.notEqual(plan.items[0].artifact_id, old.items[0].artifact_id);
    assert.equal(await client.execute(dispose, ''), okDispose);
  } finally {
    await host.dispose();
  }
});

test('engine pins and cancelled preview scopes never reach the native hash capability', async () => {
  const host = createShadowTestPorts();
  let created = 0;
  const ports = { ...host.ports, sha256: {
    ...host.ports.sha256,
    async create() {
      created++;
      return host.ports.sha256.create();
    },
  } };
  try {
    const invalid = instance(ports);
    const input = { ...oracle.typed_request, engine_pin: { engine: 'rust' } };
    assert.equal(JSON.parse(await invalid.execute(control, chunk(input))).error.code, 'host_sequence_invalid');
    assert.equal(await invalid.execute(dispose, ''), okDispose);
    const cancelled = instance(ports);
    cancelled.cancel();
    assert.equal(JSON.parse(await cancelled.execute(control, chunk(oracle.typed_request))).error.code, 'host_cancelled');
    assert.equal(await cancelled.execute(dispose, ''), okDispose);
    assert.equal(created, 0);
  } finally {
    await host.dispose();
  }
});
