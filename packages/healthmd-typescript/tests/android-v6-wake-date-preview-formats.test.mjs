import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);
const control = '{"version":1,"op":"planWakeDateV6SummaryFormats"}';
const dispose = '{"version":1,"op":"disposeSession"}';
const legacy = JSON.parse(readFileSync(new URL('./fixtures/android-v6-wake-date-preview-json-oracle-v1.json', import.meta.url)));
const digest = value => createHash('sha256').update(value).digest('hex');

function readOracle(name, pin, kind = 'format') {
  const raw = readFileSync(new URL(`./fixtures/android-v6-wake-date-preview-${name}-oracle-v1.json`, import.meta.url));
  assert.equal(digest(raw), pin);
  const oracle = JSON.parse(raw);
  assert.equal(oracle.schema, `healthmd.android_v6_wake_date_preview_${kind}_oracle`);
  assert.equal(oracle.schema_version, 1);
  if (kind === 'metadata') assert.equal(oracle.include_metadata, true);
  return oracle.cases;
}

const main = readOracle('format', '36392ed2006a2137f44adc99cf5d54fff16ffc72c0f7ffc52d3143f40eccfefc');
const edge = readOracle('format-edge', '56d239732250ce57c7e1dc4f028bacb5b00bca2724c3addb0fbcb5c7c6858daa');
const metadata = readOracle('metadata', '9868a6c9a09cf4addbe19ba8dd0eb73d9e8b2d263f88b2608217fd2b7db55426', 'metadata');
const input = (sample, formats) => ({
  ...legacy.typed_request, schema: 'healthmd.android_v6_wake_date_summary_format_preview', interface_version: 3,
  request_id: sample.request_id, session_id: sample.session_id, owner_date: sample.owner_date,
  ...(sample.accepted_facts ?? sample.source_facts),
  formats: formats ?? sample.selected_formats.map(format => format.toLowerCase()),
});
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');

async function run(request, verify) {
  const host = createShadowTestPorts();
  try {
    const client = context.HealthMdDailyShadowHost.createControl(host.ports);
    const result = JSON.parse(await client.execute(control, encode(request)));
    verify(result);
    assert.equal(await client.execute(dispose, ''), '{"ok":true,"result":null}');
  } finally {
    await host.dispose();
  }
}

async function assertNativePlans(samples, includeMetadata) {
  for (const sample of samples) {
    const request = input(sample);
    if (includeMetadata) Object.assign(request, { interface_version: 4, include_metadata: true });
    await run(request, result => {
      if (sample.public_plan_utf8 === null) {
        assert.equal(sample.preview_day_omitted, true);
        assert.equal(result.error.code, 'host_sequence_invalid');
        return;
      }
      assert.equal(result.ok, true, sample.id);
      const { plan, chunksBase64 } = result.result;
      assert.equal(chunksBase64.length, plan.items.length);
      const items = plan.items.map(({ byte_count, sha256, ...item }, index) => {
        const content_base64 = chunksBase64[index];
        const bytes = Buffer.from(content_base64, 'base64');
        assert.equal(bytes.toString('base64'), content_base64);
        assert.equal(bytes.length, byte_count);
        assert.equal(digest(bytes), sha256);
        return { ...item, content_base64, byte_count, sha256 };
      });
      assert.equal(JSON.stringify({ ...plan, items }), sample.public_plan_utf8, sample.id);
    });
  }
}

test('all 15 format selections and the numeric edges reproduce the native plan bytes', async () => {
  assert.equal(main.length, 36);
  assert.equal(edge.length, 1);
  await assertNativePlans([...main, ...edge], false);
});

test('metadata-enabled selections reproduce the exact native plan and frontmatter bytes', async () => {
  assert.equal(metadata.length, 37);
  await assertNativePlans(metadata, true);
});

test('the format host refuses an empty, crossed, unknown, or reordered selection', async () => {
  for (const formats of [[], ['json', 'json'], ['pdf'], ['csv', 'json'], 'json']) {
    await run(input(main[0], formats), result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
  await run({ ...input(main[0]), interface_version: 2 },
    result => assert.equal(result.error.code, 'host_sequence_invalid'));
});

test('the format host binds the metadata flag to a closed versioned request', async () => {
  const retained = input(main[0]);
  for (const request of [
    { ...retained, include_metadata: true },
    { ...retained, interface_version: 4 },
    { ...retained, interface_version: 4, include_metadata: false },
    { ...retained, interface_version: 4, include_metadata: 'true' },
  ]) {
    await run(request, result => assert.equal(result.error.code, 'host_sequence_invalid'));
  }
});
