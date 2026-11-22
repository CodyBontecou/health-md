import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const fixture = JSON.parse(await readFile(new URL('./fixtures/android-v7-body-native-preview-v1.json', import.meta.url)));
const bundle = await readFile(new URL('../dist/v7-body-preview-host.js', import.meta.url), 'utf8');
const frame = op => JSON.stringify({ version: 1, op });
const base64 = text => Buffer.from(text).toString('base64');
const ok = result => JSON.stringify({ ok: true, result });

test('closed bundle matches the native Body preview and retires after one result', async () => {
  const globals = {};
  runInNewContext(bundle, globals);
  const control = globals.HealthMdDailyShadowHost.createControl();
  assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(fixture.settings.utf8)), ok(null));
  assert.equal(await control.execute(frame('renderV7BodyPreview'), base64(fixture.capture.utf8)), ok(base64(fixture.preview_v7.utf8)));
  assert.equal(JSON.parse(await control.execute(frame('renderV7BodyPreview'), base64(fixture.capture.utf8))).error.code, 'invalid_request');
  assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));
  assert.equal(JSON.parse(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(fixture.settings.utf8))).error.code, 'invalid_request');
});

test('closed bundle refuses crossed frames and cancels before publishing output', async () => {
  const globals = {};
  runInNewContext(bundle, globals);
  const control = globals.HealthMdDailyShadowHost.createControl();
  const rejected = '{"ok":false,"error":{"stage":"render","code":"invalid_request","message":"invalid_request"}}';
  assert.equal(await control.execute(frame('renderV7BodyPreview'), base64(fixture.capture.utf8)), rejected);
  assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), 'AB=='), rejected);
  assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(fixture.settings.utf8)), ok(null));
  assert.equal(await control.execute(frame('disposeSession'), 'eA=='), rejected);
  const running = control.execute(frame('renderV7BodyPreview'), base64(fixture.capture.utf8));
  control.cancel();
  assert.equal(JSON.parse(await running).error.code, 'host_cancelled');
  assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));
});

test('expansion frames carry the full native document and reject a crossed settings contract', async () => {
  const expanded = JSON.parse(await readFile(new URL('./fixtures/android-v7-three-group-native-preview-v1.json', import.meta.url)));
  const globals = {};
  runInNewContext(bundle, globals);
  for (const [settings, operation, exact] of [
    [expanded.settings.utf8, 'renderV7ExpansionPreview', true],
    [fixture.settings.utf8, 'renderV7ExpansionPreview', false],
    [expanded.settings.utf8, 'renderV7BodyPreview', false],
  ]) {
    const control = globals.HealthMdDailyShadowHost.createControl();
    assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(settings)), ok(null));
    const response = await control.execute(frame(operation), base64(expanded.capture.utf8));
    if (exact) assert.equal(response, ok(base64(expanded.preview_v7.utf8)));
    else assert.equal(JSON.parse(response).error.code, 'invalid_request');
    assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));
  }
});

test('four-format frames return the full keyed file set and reject crossed settings', async () => {
  const four = JSON.parse(await readFile(new URL('./fixtures/android-v7-four-format-native-preview-v1.json', import.meta.url)));
  const globals = {};
  runInNewContext(bundle, globals);
  for (const [settings, operation, exact] of [
    [four.settings.utf8, 'renderV7FourFormatPreview', true],
    [four.settings.utf8.replace('"CSV"', '"JSON"'), 'renderV7FourFormatPreview', false],
    [four.settings.utf8, 'renderV7ExpansionPreview', false],
  ]) {
    const control = globals.HealthMdDailyShadowHost.createControl();
    assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(settings)), ok(null));
    const response = await control.execute(frame(operation), base64(four.capture.utf8));
    const expected = Object.fromEntries(Object.entries(four.previews).map(([format, file]) => [format, base64(file.utf8)]));
    if (exact) assert.equal(response, ok(expected));
    else assert.equal(JSON.parse(response).error.code, 'invalid_request');
    assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));
  }
});

test('the four-format bridge transports native bytes beyond the old capture and file ceilings', async () => {
  const raw = await readFile(new URL('./fixtures/android-v7-large-four-format-native-preview-v1.json', import.meta.url));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash(raw), 'ba98432273139397b5c86a1d9f33116fa73de4e05ee1ce3678ec9bd32361731b');
  const exact = JSON.parse(raw);
  assert.equal(exact.capture.bytes, 17_451);
  assert.equal(exact.previews.json.bytes, 44_984);
  for (const file of [exact.settings, exact.capture, ...Object.values(exact.previews)]) {
    assert.equal(Buffer.byteLength(file.utf8), file.bytes);
    assert.equal(hash(file.utf8), file.sha256);
  }
  const globals = {};
  runInNewContext(bundle, globals);
  const control = globals.HealthMdDailyShadowHost.createControl();
  assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(exact.settings.utf8)), ok(null));
  const reply = await control.execute(frame('renderV7FourFormatPreview'), base64(exact.capture.utf8));
  const files = Object.fromEntries(Object.entries(exact.previews).map(([key, file]) => [key, base64(file.utf8)]));
  assert.equal(reply, ok(files));
  assert.ok(Buffer.byteLength(reply) < 98_304);
  assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));

  const oversized = globals.HealthMdDailyShadowHost.createControl();
  assert.equal(await oversized.execute(frame('acceptV7BodyPreviewSettings'), base64(exact.settings.utf8)), ok(null));
  const trailing = Buffer.alloc(65_537, 32);
  trailing.write(exact.capture.utf8);
  const refusal = await oversized.execute(frame('renderV7FourFormatPreview'), base64(trailing));
  assert.equal(JSON.parse(refusal).error.code, 'invalid_request');
});

test('the closed bridge returns the sealed reproductive and mindfulness detail above 64 KiB', async () => {
  const raw = await readFile(new URL('./fixtures/android-v7-reproductive-mindfulness-native-preview-v1.json', import.meta.url));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash(raw), '9829c7667019d216b71359372bebd5a1e5f676f1b760c9cc57c45cbae064fc41');
  const native = JSON.parse(raw);
  for (const file of [native.settings, native.capture, ...Object.values(native.previews)]) {
    assert.equal(Buffer.byteLength(file.utf8), file.bytes);
    assert.equal(hash(file.utf8), file.sha256);
  }
  assert.equal(Object.values(native.previews).reduce((bytes, file) => bytes + file.bytes, 0), 67_293);
  const globals = {};
  runInNewContext(bundle, globals);
  const control = globals.HealthMdDailyShadowHost.createControl();
  assert.equal(await control.execute(frame('acceptV7BodyPreviewSettings'), base64(native.settings.utf8)), ok(null));
  const reply = await control.execute(frame('renderV7FourFormatPreview'), base64(native.capture.utf8));
  const expected = Object.fromEntries(Object.entries(native.previews).map(([key, file]) => [key, base64(file.utf8)]));
  assert.equal(reply, ok(expected));
  assert.ok(Buffer.byteLength(reply) <= 98_304);
  assert.equal(await control.execute(frame('disposeSession'), ''), ok(null));

  const settings = JSON.parse(native.settings.utf8);
  settings.detailOverrides.reproductive_health = 'sessions';
  const crossed = globals.HealthMdDailyShadowHost.createControl();
  assert.equal(await crossed.execute(frame('acceptV7BodyPreviewSettings'), base64(JSON.stringify(settings))), ok(null));
  assert.equal(JSON.parse(await crossed.execute(frame('renderV7FourFormatPreview'), base64(native.capture.utf8))).error.code,
    'invalid_request');
});
