import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createAndroidFrozenV4Renderer } from '../dist/render/android-frozen-v4.js';
import { createAndroidFrozenSdkSemanticSession } from '../dist/domain/android-frozen-sdk.js';
import { losslessJson } from '../dist/encoding/json.js';
import { exactScalars } from '../dist/encoding/numbers.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixtureBytes = readFileSync(new URL('./fixtures/android-frozen-weight-entry-native-capture-v1.json', import.meta.url));
assert.equal(fixtureBytes.length, 56131);
assert.equal(sha(fixtureBytes), 'b2c97d47349b2f9017b3e7a4ec2ee5ad0c6a78b653e4511885a174578bbc2160');
const cases = JSON.parse(fixtureBytes).cases;
assert.equal(cases.length, 2);
const positive = cases.find(item => item.case_id === 'steps-body-bmi');
const controlBytes = readFileSync(new URL('./fixtures/android-frozen-weight-entry-boundaries-rust-v1.json', import.meta.url));
assert.equal(sha(controlBytes), '41634242f1ff2e69ff9e3f22de4df5f493ba118ca3b8184a9738bb9a533b1b10');
const controls = JSON.parse(controlBytes).cases;
const notCancelled = { isCancelled: () => false };
async function canonical(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, { write: async chunk => chunks.push(Buffer.from(chunk)) }, async () => {});
  return Buffer.concat(chunks);
}
async function ownSemantic(item = positive) {
  const input = item.frozen_input;
  const semantic = await createAndroidFrozenSdkSemanticSession(Buffer.from(input.semantic_configuration_utf8), {
    json: losslessJson, scalars: exactScalars, yieldToHost: async () => {},
  });
  let value;
  for (const batch of input.semantic_batches_utf8) value = await semantic.processBatch(Buffer.from(batch), notCancelled);
  const bytes = await canonical(value);
  assert.equal(bytes.toString(), input.semantic_result_utf8);
  return { value, calendarTimeZone: 'UTC', descriptor: { byteCountDecimal: String(bytes.length), sha256: sha(bytes) } };
}
async function open(item = positive, options = {}) {
  const host = createShadowTestPorts();
  const ports = options.wrapPorts ? options.wrapPorts(host.ports, host) : host.ports;
  try {
    const renderer = await createAndroidFrozenV4Renderer(
      options.config ?? Buffer.from(item.frozen_input.render_configuration_utf8), await ownSemantic(item),
      { json: losslessJson, scalars: exactScalars, ports, operation: options.operation ?? 'local_weight_entry' });
    return { host, renderer };
  } catch (error) { await host.dispose(); throw error; }
}
async function accept(renderer, item = positive) {
  for (const raw of item.frozen_input.render_batches_utf8) await renderer.processBatch(Buffer.from(raw), notCancelled);
}
async function assertPlan(plan, expected, host) {
  assert.deepEqual(plan.header, {
    schema: expected.schema, artifactPlanVersion: expected.artifact_plan_version,
    requestId: expected.request_id, sessionId: expected.session_id, profile: expected.profile,
    artifactCount: expected.items.length, totalByteCountDecimal: String(expected.total_byte_count),
  });
  assert.equal(plan.artifacts.length, expected.items.length);
  for (let index = 0; index < expected.items.length; index++) {
    const original = expected.items[index];
    assert.ok(Number.isSafeInteger(original.byte_count) && original.byte_count <= 8388608);
    const item = plan.artifacts[index];
    assert.deepEqual(item.descriptor, {
      artifactId: original.artifact_id, relativePath: original.relative_path,
      mediaType: original.media_type, writeMode: original.write_mode,
      byteCountDecimal: String(original.byte_count), sha256: original.sha256,
    });
    const chunks = [];
    for (let offset = 0; offset < original.byte_count; offset += 65536) {
      chunks.push(Buffer.from(await host.ports.spool.read(item.storage, String(offset), 65536)));
    }
    const content = Buffer.concat(chunks);
    assert.deepEqual(content, Buffer.from(original.content_base64, 'base64'));
    assert.equal(sha(content), original.sha256);
  }
}
function mutation(fn) {
  const batch = JSON.parse(positive.frozen_input.render_batches_utf8[0]);
  fn(batch.days[0].individual_entries[0], batch);
  return Buffer.from(JSON.stringify(batch));
}
function failure(code) { return error => { assert.equal(error.code, code); return true; }; }

for (const item of cases) {
  test('actual own SDK semantics and complete native/Rust weight-entry plan: ' + item.case_id, async () => {
    const { renderer, host } = await open(item);
    try {
      await accept(renderer, item);
      const plan = await renderer.finish(notCancelled);
      await assertPlan(plan, JSON.parse(item.attested_full_plan_utf8), host);
      assert.equal(plan.artifacts.length, item.case_id === 'steps-body-bmi' ? 2 : 1);
      assert.equal(item.frozen_input.capture_count, 1);
      if (item.generic_control_response !== null) {
        const generic = JSON.parse(Buffer.from(item.generic_control_response.results.at(-1).bytes_base64, 'base64'));
        assert.notEqual(generic.items.at(-1).content_base64, JSON.parse(item.attested_full_plan_utf8).items.at(-1).content_base64);
      }
    } finally { await renderer.dispose(); assert.equal(host.inspection().totalBytes, 0); assert.equal(host.inspection().hashCount, 0); await host.dispose(); }
  });
}

for (const control of controls) {
  test('actual public Rust trajectory, recovery and cancellation: ' + control.case_id, async () => {
    const { host, renderer } = await open();
    try {
      for (let index = 0; index < control.request.steps.length; index++) {
        const step = control.request.steps[index];
        if (step.op !== 'render_batch' && step.op !== 'render_finish') continue;
        const expected = control.response.results[index];
        let probes = 0;
        const cancellation = { isCancelled: () => step.cancelled === true ||
          (step.cancel_after_probe !== undefined && ++probes >= step.cancel_after_probe) };
        let actual;
        try {
          actual = step.op === 'render_batch'
            ? await renderer.processBatch(Buffer.from(step.json), cancellation)
            : await renderer.finish(cancellation);
          assert.equal(expected.ok, true, 'Rust expected failure at this frontier');
        } catch (error) {
          assert.equal(expected.ok, false, 'Rust expected success at this frontier');
          assert.equal(error.code, expected.error.code);
          if (step.op === 'render_finish') {
            assert.equal(host.inspection().hashCount, 0);
            if (expected.error.code !== 'render_session_terminal') assert.equal(host.inspection().spools.length, 0);
          }
          continue;
        }
        if (step.op === 'render_batch') assert.deepEqual(Buffer.from(actual.bytes), Buffer.from(expected.bytes_base64, 'base64'));
        else await assertPlan(actual, JSON.parse(Buffer.from(expected.bytes_base64, 'base64')), host);
      }
    } finally { await renderer.dispose(); assert.equal(host.inspection().totalBytes, 0); await host.dispose(); }
  });
}

test('known-valid forms outside the closed weight operation remain explicitly unsupported', async () => {
  for (const change of [
    c => { c.calendar_time_zone = 'Etc/UTC'; }, c => { c.formats = ['markdown']; },
    c => { c.write_mode = 'append'; }, c => { c.include_platform_extensions = true; },
  ]) {
    const config = JSON.parse(positive.frozen_input.render_configuration_utf8); change(config);
    await assert.rejects(open(positive, { config: Buffer.from(JSON.stringify(config)) }), failure('host_scope_unsupported'));
  }
  for (const change of [
    entry => { entry.ordinal = 1; }, entry => { entry.document = null; },
    entry => { entry.output_keys = ['steps']; }, entry => { entry.title = 'Other'; },
    entry => { entry.frontmatter = { ignored: 'value' }; }, entry => { entry.body_lines = ['ignored']; },
    entry => { entry.document.lines = ['native\rline']; },
    (entry, batch) => { batch.days[0].individual_entries.push({ ...entry, entry_id: 'another' }); },
  ]) {
    const { renderer, host } = await open();
    try {
      await assert.rejects(renderer.processBatch(mutation(change), notCancelled), failure('host_scope_unsupported'));
      await accept(renderer);
      await assertPlan(await renderer.finish(notCancelled), JSON.parse(positive.attested_full_plan_utf8), host);
    } finally { await renderer.dispose(); await host.dispose(); }
  }
});

test('existing local overwrite admission does not accept the new entry', async () => {
  const { renderer, host } = await open(positive, { operation: 'local_overwrite' });
  try { await assert.rejects(renderer.processBatch(Buffer.from(positive.frozen_input.render_batches_utf8[0]), notCancelled), failure('host_scope_unsupported')); }
  finally { await renderer.dispose(); await host.dispose(); }
});

test('native failure during the entry append cleans all owned capabilities and preserves identity', async () => {
  const original = new Error('fixed synthetic native append failure');
  const { renderer, host } = await open(positive, { wrapPorts: (ports, owner) => ({ ...ports, spool: {
    ...ports.spool,
    async append(handle, offset, bytes) {
      if (owner.inspection().spools.length === 2) throw original;
      return ports.spool.append(handle, offset, bytes);
    },
  } }) });
  try {
    await accept(renderer);
    await assert.rejects(renderer.finish(notCancelled), error => error === original);
    assert.equal(host.inspection().hashCount, 0);
    assert.equal(host.inspection().spools.length, 0);
  } finally { await renderer.dispose(); await renderer.dispose(); await host.dispose(); }
});
