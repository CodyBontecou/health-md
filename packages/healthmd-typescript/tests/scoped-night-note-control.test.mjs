import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
import { append, begin, command, dispose, failure, open, readAll, success, upload } from './helpers/daily-shadow-driver.mjs';

const operation = 'android_frozen_v4_scoped_night_note_shadow';
const kind = 'scoped_note_input';
const fixture = readFileSync(new URL('./fixtures/scoped-night-note-native-inputs-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'), 'eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5');
const { cases } = JSON.parse(fixture);
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8'), context, { timeout: 2000 });
const { createControl } = context.HealthMdDailyShadowHost;
function input(item = cases[0]) {
  assert.equal(item.profile, 'ANDROID_FROZEN_V4');
  return {
    profile: 'android_frozen_v4',
    calendar_timezone: item.calendar_timezone,
    record_json: item.record_json_utf8,
    bases: item.bases_utf8,
    markdown: item.markdown_utf8,
    selected_properties: item.selected_properties,
    inject_sections: item.inject_sections,
  };
}

test('packaged scoped note control returns eight actual native patch bytes and exact descriptors', async () => {
  assert.equal(cases.length, 8);
  for (const item of cases) {
    const host = createShadowTestPorts();
    const control = createControl(host.ports);
    try {
      await open(control, operation);
      await failure(control, command('notePatchDescriptor'), 'host_sequence_invalid');
      assert.equal(await upload(control, kind, JSON.stringify(input(item)), 0, 127), null);
      const descriptor = await success(control, command('notePatchDescriptor'));
      const expected = Buffer.from(item.actual_patch_utf8);
      assert.deepEqual(descriptor, { byteCountDecimal: String(expected.length), sha256: item.actual_patch_sha256 });
      assert.deepEqual(await readAll(control, 'readNotePatch', descriptor, {}, 101), expected, item.case_id);
      await failure(control, command('readNotePatch', { offsetDecimal: String(expected.length + 1), maximumBytes: 1 }), 'host_sequence_invalid');
      await failure(control, command('readNotePatch', { offsetDecimal: '0', maximumBytes: 65_537 }), 'host_sequence_invalid');
      await failure(control, command('finishPlan'), 'host_sequence_invalid');
    } finally {
      await dispose(control, host);
    }
  }
});

test('scoped note lane rejects cross-mode, malformed, oversized and unverified uploads before publishing', async () => {
  const oldHost = createShadowTestPorts();
  const oldControl = createControl(oldHost.ports);
  const payload = Buffer.from(JSON.stringify(input()));
  const admission = (uploadKind, size = payload.length, ordinal = 0) => command('beginInput', {
    kind: uploadKind, ordinalDecimal: String(ordinal), byteCountDecimal: String(size), sha256: '0'.repeat(64),
  });
  await open(oldControl);
  await failure(oldControl, admission(kind), 'host_sequence_invalid');
  await failure(oldControl, command('notePatchDescriptor'), 'host_sequence_invalid');
  await dispose(oldControl, oldHost);

  const host = createShadowTestPorts();
  const control = createControl(host.ports);
  try {
    await open(control, operation);
    await failure(control, admission('semantic_configuration'), 'host_sequence_invalid');
    await failure(control, admission(kind, 262_145), 'host_limit_exceeded');
    await failure(control, admission(kind, payload.length, 1), 'host_sequence_invalid');
    for (const [bytes, code, hash] of [
      [payload, 'host_digest_mismatch', '0'.repeat(64)],
      [Buffer.from(payload.toString().replace('"bases":', '"profile":')), 'host_sequence_invalid'],
      [Buffer.from(JSON.stringify({ ...input(), destination: '/synthetic' })), 'host_sequence_invalid'],
      [Buffer.from(JSON.stringify({ ...input(), selected_properties: [false] })), 'host_sequence_invalid'],
      [Buffer.from(JSON.stringify({ ...input(), calendar_timezone: 'Europe/Paris' })), 'host_scope_unsupported'],
    ]) {
      const token = await begin(control, kind, bytes, 0, hash);
      await append(control, token, 0, bytes);
      await failure(control, command('commitInput', { upload: token }), code);
      await failure(control, command('notePatchDescriptor'), 'host_sequence_invalid');
      assert.equal(host.inspection().hashCount, 0);
      assert.deepEqual(host.inspection().spools, []);
    }
    assert.equal(await upload(control, kind, payload), null);
  } finally {
    await dispose(control, host);
  }
});

test('scoped note cancels during parse or seal and releases all private capabilities', async () => {
  for (const boundary of ['yield', 'seal', 'callback']) {
    const host = createShadowTestPorts();
    let stop;
    const reached = new Promise(resolve => { stop = resolve; });
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const pause = async () => { stop(); await gate; };
    const ports = {
      ...host.ports,
      yieldToHost: boundary === 'yield' ? pause : host.ports.yieldToHost,
      spool: {
        ...host.ports.spool,
        async seal(id, descriptor) {
          if (boundary === 'callback') throw new Error('opaque callback diagnostic');
          await pause();
          await host.ports.spool.seal(id, descriptor);
        },
      },
    };
    const control = createControl(ports);
    try {
      await open(control, operation);
      const payload = JSON.stringify(input()) + (boundary === 'yield' ? ' '.repeat(70_000) : '');
      const attempt = upload(control, kind, payload);
      if (boundary !== 'callback') {
        await reached;
        await failure(control, command('notePatchDescriptor'), 'host_busy');
        control.cancel();
        resume();
      }
      await assert.rejects(attempt, new RegExp(boundary === 'callback' ? 'host_unavailable' : 'host_cancelled'));
      await failure(control, command('notePatchDescriptor'), 'host_disposed');
      assert.equal(host.inspection().hashCount, 0);
      assert.deepEqual(host.inspection().spools, []);
    } finally {
      await dispose(control, host);
    }
  }
});
