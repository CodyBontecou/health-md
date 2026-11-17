import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareAndroidFrozenNightNotePatch } from '../dist/render/android-frozen-scoped-note.js';
import { RenderFailure } from '../dist/render/android-frozen-v4-errors.js';

const fixtureBytes = readFileSync(new URL('./fixtures/scoped-night-note-native-inputs-v1.json', import.meta.url));
assert.equal(fixtureBytes.length, 14353);
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'), 'eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5');
const fixture = JSON.parse(fixtureBytes.toString('utf8'));
assert.equal(fixture.cases.length, 8);
const yieldToHost = async () => {};
function input(item = fixture.cases[0]) {
  assert.equal(item.profile, 'ANDROID_FROZEN_V4');
  assert.equal(item.calendar_timezone, 'UTC');
  return {
    profile: 'android-frozen-v4', recordJson: item.record_json_utf8,
    calendarTimezone: item.calendar_timezone, bases: item.bases_utf8,
    markdown: item.markdown_utf8, selectedProperties: item.selected_properties,
    injectSections: item.inject_sections,
  };
}
function code(expected) {
  return (error) => {
    assert.ok(error instanceof RenderFailure);
    assert.equal(error.code, expected);
    return true;
  };
}
for (const item of fixture.cases) {
  test('actual native/Rust patch bytes: ' + item.case_id, async () => {
    const request = Object.freeze(input(item));
    const selectedBefore = [...request.selectedProperties];
    const patch = await prepareAndroidFrozenNightNotePatch(request, yieldToHost);
    assert.equal(patch, item.actual_patch_utf8);
    const bytes = Buffer.from(patch, 'utf8');
    assert.equal(bytes.length, Buffer.byteLength(item.actual_patch_utf8));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.actual_patch_sha256);
    assert.deepEqual(request.selectedProperties, selectedBefore);
  });
}

test('projection follows native Bases order and permits absent selected names', async () => {
  const item = fixture.cases.find((row) => row.source_capture_id === 'steps-body-bmi' && !row.inject_sections);
  const request = input(item);
  request.selectedProperties = [...request.selectedProperties].reverse().concat('missing_native_property', 'absent Unicode 💖', 'true', 'é'.repeat(64));
  assert.equal(await prepareAndroidFrozenNightNotePatch(request, yieldToHost), item.actual_patch_utf8);
});

test('record source text and decoded nested duplicates remain opaque inside metadata', async () => {
  const request = input();
  request.recordJson = '{ "type" : "health-data", "date" : "2026-03-15", "nested" : {"a":1,"a":2}, "float":81.000 }';
  const patch = await prepareAndroidFrozenNightNotePatch(request, yieldToHost);
  const line = patch.split('\n').find((row) => row.startsWith('healthmd_daily_injection_v2: '));
  const envelope = JSON.parse(JSON.parse(line.slice('healthmd_daily_injection_v2: '.length)));
  assert.equal(envelope.record_json, request.recordJson);
  assert.deepEqual(envelope.time_context, { calendar_timezone: 'UTC', timestamp_timezone: 'UTC' });
  assert.equal(envelope.record_profile, 'android-frozen-v4');
});

test('closed capture admission rejects decoded root duplicates, authority and invalid dates', async () => {
  const controls = [
    '{"type":"health-data","date":"2026-03-15","date":"2026-03-15"}',
    '{"type":"health-data","date":"2026-03-15","unknown":1,"\\u0075nknown":2}',
    '{"type":"health-data","date":"2026-03-15","schemaVersion":4}',
    '{"type":"health-data","date":"2026-03-15","time_context":null}',
    '{"type":"health-data","date":"2026-03-15","healthkit_record_archive":null}',
    '{"type":"health-data","date":"2026-02-30"}',
    '{"type":"health-data","date":"2025-02-29"}',
    '{"type":"health-data","date":"2026-3-15"}',
    '{"type":"other","date":"2026-03-15"}',
  ];
  for (const recordJson of controls) {
    await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), recordJson }, yieldToHost), code('render_presentation_mismatch'));
  }
});

test('unsupported profile, clock, JSON and non-native YAML are deterministic closed failures', async () => {
  const controls = [
    { profile: 'android-analytical-v5' }, { calendarTimezone: 'Etc/UTC' },
    { recordJson: '{' }, { recordJson: '{"type":"health-data","date":"2026-03-15","ignored":"\\ud800"}' },
    { bases: '---\r\nsteps: 1234\r\n---\r\n' },
    { bases: '---\nsteps: [1234]\n---\n' },
    { bases: '---\n"steps": 1234\n---\n' },
    { bases: '---\nsteps: |\n  1234\n---\n' },
    { bases: '---\ntrue: value\n---\n' },
    { markdown: '---\nprivate: value\n---\nbody' },
    { markdown: '# Heading\r\n' }, { markdown: '\ufeff# Heading\n' },
  ];
  for (const control of controls) {
    await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), ...control }, yieldToHost), code('host_scope_unsupported'));
  }
});

test('selected names retain source bounds and duplicate/reserved rejection', async () => {
  for (const selectedProperties of [['steps', 'steps'], ['healthmd_injection_kind'], ['healthmd_daily_injection_v1'], ['healthmd_daily_injection_v2'], [''], ['x'.repeat(129)], ['é'.repeat(65)], Array.from({ length: 513 }, (_, i) => 'missing_' + i)]) {
    await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), selectedProperties }, yieldToHost), code('render_presentation_mismatch'));
  }
  await prepareAndroidFrozenNightNotePatch({ ...input(), selectedProperties: Array.from({ length: 512 }, (_, i) => 'missing_' + i) }, yieldToHost);
  await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), bases: '---\nsteps: 1234\nsteps: 1234\n---\n' }, yieldToHost), code('render_presentation_mismatch'));
});

test('8MiB document/output and NUL controls are enforced before unbounded projection', async () => {
  for (const key of ['recordJson', 'bases', 'markdown']) {
    await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), [key]: 'x'.repeat(8 * 1024 * 1024 + 1) }, yieldToHost), code('artifact_too_large'));
    await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), [key]: 'synthetic\0' }, yieldToHost), code('artifact_too_large'));
  }
  await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), markdown: 'x'.repeat(8 * 1024 * 1024), injectSections: true }, yieldToHost), code('artifact_too_large'));
});

test('injected host yield failures propagate unchanged', async () => {
  const original = new Error('fixed synthetic yield failure');
  const recordJson = '{"type":"health-data","date":"2026-03-15","padding":"' + 'x'.repeat(70000) + '"}';
  await assert.rejects(prepareAndroidFrozenNightNotePatch({ ...input(), recordJson }, async () => { throw original; }), (error) => error === original);
});
