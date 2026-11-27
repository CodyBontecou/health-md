import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import { renderAndroidV6ExistingNote } from '../dist/render/android-v6-existing-note.js';
import { writeScopedNoteStage } from '../dist/render/scoped-note-frontmatter.js';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = readFileSync(new URL('./fixtures/android-v6-existing-note-oracle-v1.json', import.meta.url));
const oracle = JSON.parse(fixture);
const request = {
  existing: oracle.existing.utf8,
  patch: oracle.prepared_patch.utf8,
  ownerDate: oracle.owner_date,
  calendarTimezone: oracle.calendar_timezone,
};
const encode = input => Buffer.from(JSON.stringify(input));
const control = '{"version":1,"op":"renderWakeDateV6ExistingNote"}';
const dispose = '{"version":1,"op":"disposeSession"}';
const bundle = readFileSync(new URL('../dist/daily-shadow-host.js', import.meta.url), 'utf8');
const context = createContext({ Uint8Array, ArrayBuffer, DataView }, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);

test('portable v6 frontmatter exactly matches the JNI merge and locked Rust stage', () => {
  assert.equal(digest(fixture), '95a039965865c982ad67eb221c002a0c7f2cf946583eae7a87ad17e86efe8e14');
  for (const witness of [oracle.existing, oracle.prepared_patch, oracle.merged_note, oracle.rust_stage]) {
    assert.equal(Buffer.byteLength(witness.utf8), witness.bytes);
    assert.equal(digest(witness.utf8), witness.sha256);
  }
  const stage = [];
  assert.equal(writeScopedNoteStage({ kind: 'frontmatter', plan: JSON.parse(oracle.rust_stage.utf8) }, {
    utf8ByteLength: text => Buffer.byteLength(text),
    write(text) { stage.push(text); },
  }), oracle.merged_note.bytes);
  assert.equal(stage.join(''), oracle.merged_note.utf8);
  assert.deepEqual(Buffer.from(renderAndroidV6ExistingNote(encode(request))), Buffer.from(oracle.merged_note.utf8));
});

test('private v6 note controller yields only the exact descriptor and accepts one render', async () => {
  const host = createShadowTestPorts();
  try {
    const client = context.HealthMdDailyShadowHost.createControl(host.ports);
    const chunk = encode(request).toString('base64');
    assert.deepEqual(JSON.parse(await client.execute(control, chunk)), {
      ok: true, result: { byteCountDecimal: String(oracle.merged_note.bytes), sha256: oracle.merged_note.sha256 },
    });
    assert.equal(JSON.parse(await client.execute(control, chunk)).error.code, 'host_sequence_invalid');
    assert.deepEqual(JSON.parse(await client.execute(dispose, '')), { ok: true, result: null });
  } finally {
    await host.dispose();
  }
});

test('private v6 note controller refuses crossed authority, sections and unsupported YAML', async () => {
  for (const changes of [
    { ownerDate: '2026-03-09' },
    { calendarTimezone: 'UTC' },
    { patch: request.patch + '\n## Activity\nCutover test\n' },
    { existing: request.existing.replace('notes:', '"notes":') },
    { existing: request.existing.replace('notes:', 'steps: 1\r\nsteps:') },
    { existing: request.existing.replace('schema: personal.journal', 'schema: healthmd.health_data') },
    { existing: request.existing + 'x'.repeat(16_384) },
  ]) {
    const host = createShadowTestPorts();
    try {
      const client = context.HealthMdDailyShadowHost.createControl(host.ports);
      assert.equal(JSON.parse(await client.execute(control, encode({ ...request, ...changes }).toString('base64')))
        .error.code, 'host_scope_unsupported');
      assert.deepEqual(JSON.parse(await client.execute(dispose, '')), { ok: true, result: null });
    } finally {
      await host.dispose();
    }
  }
});
