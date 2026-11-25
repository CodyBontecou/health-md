import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderV7CustomMarkdown } from '../dist/operations/internal/android-v7-markdown-template.js';
import { mergeAndroidMarkdown } from '../dist/render/android-markdown-merge.js';
import { renderAndroidV7FolderDestinationPreview } from '../dist/operations/internal/android-v7-folder-destination-preview.js';
import { renderAndroidV7FourFormatPreview } from '../dist/operations/internal/android-v7-four-format-preview.js';

const hash = data => createHash('sha256').update(data).digest('hex');
const fixture = name => readFile(new URL(`./fixtures/${name}.json`, import.meta.url));
const raw = await fixture('android-v7-existing-folder-modes-native-v1');
const captureFixture = await fixture('android-v7-four-format-native-preview-v1');
const metadataFixture = await fixture('android-v7-metadata-native-writer-v1');
const native = JSON.parse(raw);
const capture = Buffer.from(JSON.parse(captureFixture).capture.utf8);
const payloadSettings = Buffer.from(JSON.parse(metadataFixture).settings.utf8);
const prior = Object.fromEntries(Object.entries(native.destination).map(([format, item]) => [format, Buffer.from(item.utf8)]));
const formats = ['markdown', 'bases', 'json', 'csv'];

function exact(bytes, expected) {
  assert.equal(bytes.length, expected.bytes);
  assert.equal(hash(bytes), expected.sha256);
  if (expected.utf8 !== undefined) assert.deepEqual(Buffer.from(bytes), Buffer.from(expected.utf8));
}

test('matches the independently repeated Kotlin Append and Update previews and writes', async () => {
  assert.equal(hash(raw), '72cb822d09ba11faaa2c1e99d9a81f67ed7fe91567eaf845d3a83fb9af7ff297');
  assert.equal(native.schema, 'healthmd.synthetic_android_analytical_v7_existing_folder_modes');
  assert.equal(hash(captureFixture), native.capture_fixture_sha256);
  assert.equal(hash(metadataFixture), native.metadata_fixture_sha256);
  for (const format of formats) exact(prior[format], native.destination[format]);
  for (const mode of ['append', 'update']) {
    const reference = native.cases[mode];
    const settings = Buffer.from(reference.settings.utf8);
    exact(settings, reference.settings);
    const outputs = await renderAndroidV7FolderDestinationPreview(settings, capture, prior);
    assert.deepEqual(Object.keys(outputs), formats);
    for (const format of formats) exact(outputs[format], reference.outputs[format]);
  }
});

test('distinguishes an empty document from a missing document and regenerates structured formats on Update', async () => {
  const generated = await renderAndroidV7FourFormatPreview(payloadSettings, capture);
  const destination = { markdown: Buffer.alloc(0), bases: null, json: Buffer.from('{}'), csv: Buffer.alloc(0) };
  const append = await renderAndroidV7FolderDestinationPreview(Buffer.from(native.cases.append.settings.utf8), capture, destination);
  assert.deepEqual(Buffer.from(append.markdown), Buffer.concat([Buffer.from('\n'), generated.markdown]));
  assert.deepEqual(append.bases, generated.bases);
  assert.deepEqual(Buffer.from(append.json), Buffer.concat([Buffer.from('{}\n'), generated.json]));
  const update = await renderAndroidV7FolderDestinationPreview(Buffer.from(native.cases.update.settings.utf8), capture, destination);
  assert.deepEqual(update, generated);
});

test('refuses inconsistent settings, incomplete baselines, malformed text and oversized replies', async () => {
  const { utf8 } = native.cases.append.settings;
  const settings = Buffer.from(utf8);
  const rejected = { message: 'unsupported_body_preview' };
  await assert.rejects(renderAndroidV7FolderDestinationPreview(payloadSettings, capture, prior), rejected);
  await assert.rejects(renderAndroidV7FourFormatPreview(settings, capture), rejected);
  await assert.rejects(renderAndroidV7FolderDestinationPreview(
    Buffer.from(utf8.replace('"APPEND"', '"OVERWRITE"')), capture, prior), rejected);
  await assert.rejects(renderAndroidV7FolderDestinationPreview(settings, capture, { markdown: null }), rejected);
  await assert.rejects(renderAndroidV7FolderDestinationPreview(settings, capture, { ...prior, markdown: Buffer.from([0xff]) }), rejected);
  await assert.rejects(renderAndroidV7FolderDestinationPreview(settings, capture, { ...prior, json: Buffer.alloc(45_000, 32) }), rejected);
  await assert.rejects(renderAndroidV7FolderDestinationPreview(settings, capture, {
    markdown: Buffer.alloc(22000, 32), bases: Buffer.alloc(22000, 32), json: null, csv: null,
  }), rejected);
});

test('preserves Kotlin field order, replacement order and line endings at their individual boundaries', () => {
  const existing = '---\r\n# comment\r\ncustom: first\r\nkey: old\r\ncustom: last\r\n---\r\n' +
    '\r\nPreamble\r\n\r\n## Body\r\n\r\nold\r\n\r\n## Journal\r\n\r\nentry\u00a0\r\n\r\n## Body\r\n\r\nsecond\r\n';
  const generated = '---\nkey: new\nempty:\u00a0\n---\n\n## Body\n\nnew\n\n## Activity\n\nsteps\n\n## Ignore\nignored\n';
  assert.equal(mergeAndroidMarkdown(existing, generated),
    '---\ncustom: last\nkey: new\nempty:\n---\n\n\nPreamble\n\n## Body\n\nnew\n\n' +
    '## Journal\n\nentry\n\n## Body\n\nsecond\n\n## Activity\n\nsteps\n');
  assert.equal(mergeAndroidMarkdown('\u001c\u3000', 'new\r'), 'new\r');
  assert.equal(mergeAndroidMarkdown('Body\r\n\r\nentry\u205f', '---\nkey: new\n---\n'),
    '---\nkey: new\n---\n\nBody\r\n\r\nentry\n');
});

const bundle = await readFile(new URL('../dist/v7-body-preview-host.js', import.meta.url), 'utf8');
const glue = await readFile(new URL('../../../apps/android/typescript-host/src/main/js/daily-shadow-native-glue.js', import.meta.url), 'utf8');

function bundledHost() {
  let callable;
  let completed;
  runInNewContext(bundle + '\n' + glue, {
    nativeModuleProxy: { HealthMdDailyShadow: {
      invoke: () => assert.fail('The destination renderer only uses its input frames'),
      complete: (token, value) => {
        assert.equal(token, 'synthetic');
        assert.ok(value);
        completed(JSON.parse(value));
      },
    } },
    RN$registerCallableModule: (name, make) => {
      assert.equal(name, 'DailyShadowCallable');
      callable = make();
    },
  });
  assert.ok(callable);
  return {
    execute: (op, data = '', extra = {}) => new Promise(resolve => {
      completed = resolve;
      callable.execute('synthetic', JSON.stringify({ version: 1, op, ...extra }), Buffer.from(data).toString('base64'));
    }),
    cancel: () => callable.cancel('synthetic'),
  };
}

async function composeFramedV5(host, mode, format, baseline, payload) {
  const boundary = 65_536;
  assert.deepEqual(await host.execute('beginV5FolderComposition', '', {
    mode, format, baselineBytes: baseline?.length ?? null, payloadBytes: payload.length,
  }), { ok: true, result: null });
  const input = baseline ? Buffer.concat([baseline, payload]) : payload;
  for (let offset = 0; offset < input.length; offset += boundary) {
    assert.deepEqual(await host.execute('acceptV5FolderCompositionPart',
      input.subarray(offset, offset + boundary), { offset }), { ok: true, result: null });
  }
  const reply = await host.execute('finishV5FolderComposition');
  assert.equal(reply.ok, true);
  const pieces = [];
  for (let offset = 0; offset < reply.result.bytes; offset += boundary) {
    const chunk = await host.execute('readV5FolderCompositionPart', '', { offset });
    assert.equal(chunk.ok, true);
    const bytes = Buffer.from(chunk.result, 'base64');
    assert.equal(bytes.toString('base64'), chunk.result);
    assert.equal(bytes.length, Math.min(boundary, reply.result.bytes - offset));
    pieces.push(bytes);
  }
  return Buffer.concat(pieces);
}

test('the destination composition control matches 128 native v5 Append and Update publications', async () => {
  const source = await fixture('android-v5-existing-write-modes-native-v1');
  assert.equal(hash(source), '46d901498e09ae6ac48f2178cec20bf79947074f18167eff53fb81ab087dd5a8');
  const { cases, bodies } = JSON.parse(source);
  assert.equal(Object.keys(cases).length, 60);
  assert.equal(Object.values(cases).reduce((count, artifacts) => count + artifacts.length, 0), 128);
  const bytes = key => {
    const value = Buffer.from(bodies[key], 'base64');
    assert.equal(hash(value), key);
    return value;
  };
  const formatKey = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  for (const [selector, entries] of Object.entries(cases)) {
    const [, mode] = selector.split('/');
    const host = bundledHost();
    for (const item of entries) {
      const input = { mode, format: formatKey[item.format], baseline: bytes(item.baseline).toString('utf8'),
        payload: bytes(item.payload).toString('utf8') };
      assert.deepEqual(await host.execute('composeV5FolderDestination', JSON.stringify(input)),
        { ok: true, result: bytes(item.published).toString('base64') }, selector);
      assert.deepEqual(await composeFramedV5(host, mode, input.format, bytes(item.baseline), bytes(item.payload)),
        bytes(item.published), selector);
    }
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
});

test('framed v5 composition handles a split non-ASCII character and a 256 KiB Append result', async () => {
  const host = bundledHost();
  const payload = Buffer.from('{}');
  const first = Buffer.from('x'.repeat(65_535) + 'é"\\\n');
  const existing = Buffer.concat([first, Buffer.alloc(262_144 - 1 - payload.length - first.length, 34)]);
  const append = await composeFramedV5(host, 'APPEND', 'json', existing, payload);
  assert.deepEqual(append, Buffer.concat([existing, Buffer.from('\n'), payload]));
  assert.equal(append.length, 262_144);
  assert.deepEqual(await composeFramedV5(host, 'UPDATE', 'csv', Buffer.alloc(262_144, 34), payload), payload);
  for (const baseline of [null, Buffer.alloc(0)]) {
    assert.deepEqual(await composeFramedV5(host, 'APPEND', 'json', baseline, payload),
      baseline === null ? payload : Buffer.from('\n{}'));
  }
  assert.equal((await host.execute('disposeSession')).ok, true);
});

test('framed v5 composition enforces size, phase, offset and cancellation boundaries', async () => {
  const invalid = { ok: false, error: { stage: 'render', code: 'invalid_request', message: 'invalid_request' } };
  const begin = (host, baselineBytes, payloadBytes) => host.execute('beginV5FolderComposition', '',
    { mode: 'APPEND', format: 'markdown', baselineBytes, payloadBytes });
  const upload = (host, offset, bytes) => host.execute('acceptV5FolderCompositionPart', bytes, { offset });
  const read = (host, offset) => host.execute('readV5FolderCompositionPart', '', { offset });
  const finish = host => host.execute('finishV5FolderComposition');
  const host = bundledHost();
  assert.deepEqual(await begin(host, 262_145, 1), invalid);
  assert.deepEqual(await begin(host, null, 32_769), invalid);
  assert.deepEqual(await read(host, 0), invalid);
  assert.equal((await begin(host, null, 2)).ok, true);
  assert.deepEqual(await host.execute('acceptV7FramedFolderSettings', native.cases.append.settings.utf8), invalid);
  assert.deepEqual(await finish(host), invalid);
  assert.deepEqual(await upload(host, 1, '{}'), invalid);
  assert.deepEqual(await upload(host, 0, '{'), invalid);
  assert.equal((await upload(host, 0, '{}')).ok, true);
  assert.deepEqual(await upload(host, 0, '{}'), invalid);
  assert.equal((await finish(host)).ok, true);
  assert.deepEqual(await begin(host, null, 1), invalid);
  assert.deepEqual(await read(host, 1), invalid);
  assert.equal((await read(host, 0)).ok, true);
  assert.deepEqual(await read(host, 0), invalid);
  assert.equal((await begin(host, null, 1)).ok, true);
  assert.equal((await upload(host, 0, Buffer.of(0xff))).ok, true);
  assert.deepEqual(await finish(host), invalid);
  assert.equal((await host.execute('disposeSession')).ok, true);

  const over = bundledHost();
  assert.equal((await begin(over, 262_144, 1)).ok, true);
  for (let offset = 0; offset < 262_144; offset += 65_536) {
    assert.equal((await upload(over, offset, Buffer.alloc(65_536, 34))).ok, true);
  }
  assert.equal((await upload(over, 262_144, 'x')).ok, true);
  assert.deepEqual(await finish(over), invalid);

  for (const receiving of [true, false]) {
    const cancelled = bundledHost();
    assert.equal((await begin(cancelled, null, 1)).ok, true);
    if (!receiving) {
      assert.equal((await upload(cancelled, 0, 'x')).ok, true);
      assert.equal((await finish(cancelled)).ok, true);
    }
    const pending = cancelled.execute('unknownV5Control');
    await Promise.resolve();
    cancelled.cancel();
    assert.deepEqual(await pending, invalid);
    assert.deepEqual(await begin(cancelled, null, 1), invalid);
    assert.deepEqual(await read(cancelled, 0), invalid);
    assert.equal((await cancelled.execute('disposeSession')).ok, true);
  }
});

test('the v5 composition control preserves missing and empty baselines and refuses malformed inputs', async () => {
  const host = bundledHost();
  const operation = 'composeV5FolderDestination';
  const append = { mode: 'APPEND', format: 'json', payload: '{}' };
  for (const baseline of [null, '']) {
    const expected = baseline === null ? '{}' : '\n{}';
    assert.deepEqual(await host.execute(operation, JSON.stringify({ ...append, baseline })),
      { ok: true, result: Buffer.from(expected).toString('base64') });
  }
  const invalid = { ok: false, error: { stage: 'render', code: 'invalid_request', message: 'invalid_request' } };
  for (const args of [
    JSON.stringify(append),
    JSON.stringify({ ...append, baseline: 2 }),
    JSON.stringify({ ...append, baseline: null, format: 'html' }),
    JSON.stringify({ ...append, baseline: null, payload: '' }),
    JSON.stringify({ ...append, baseline: ' '.repeat(32768) }),
    '{"mode":"UPDATE","mode":"APPEND","format":"json","payload":"{}","baseline":null}',
  ]) assert.deepEqual(await host.execute(operation, args), invalid);
  assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  assert.deepEqual(await host.execute(operation, JSON.stringify({ ...append, baseline: null })), invalid);
});

test('closed Android bundle and glue return the exact native destination files', async () => {
  for (const { settings, outputs } of Object.values(native.cases)) {
    const host = bundledHost();
    assert.deepEqual(await host.execute('acceptV7BodyPreviewSettings', settings.utf8), { ok: true, result: null });
    for (const format of formats) {
      assert.deepEqual(await host.execute('acceptV7FolderBaseline', prior[format], { format, present: true }), { ok: true, result: null });
    }
    const reply = await host.execute('renderV7FolderDestinationPreview', capture);
    assert.equal(reply.ok, true);
    assert.deepEqual(Object.keys(reply.result), formats);
    for (const format of formats) exact(Buffer.from(reply.result[format], 'base64'), outputs[format]);
    assert.equal((await host.execute('renderV7FolderDestinationPreview', capture)).error.code, 'invalid_request');
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
});

test('closed destination frames handle absence, empty files, cancellation and bounded input', async () => {
  const host = bundledHost();
  const rejected = 'invalid_request';
  const baseline = (format, present, bytes = '') => host.execute('acceptV7FolderBaseline', bytes, { format, present });
  assert.equal((await baseline('bases', false)).error.code, rejected);
  assert.equal((await host.execute('acceptV7BodyPreviewSettings', native.cases.append.settings.utf8)).ok, true);
  assert.equal((await baseline('markdown', false, 'unexpected')).error.code, rejected);
  assert.equal((await baseline('markdown', true, Buffer.alloc(65_537))).error.code, rejected);
  assert.equal((await baseline('markdown', true)).ok, true);
  assert.equal((await baseline('markdown', false)).error.code, rejected);
  assert.equal((await baseline('bases', false)).ok, true);
  assert.equal((await baseline('json', false)).ok, true);
  assert.equal((await host.execute('renderV7FolderDestinationPreview', capture)).error.code, rejected);
  assert.equal((await host.execute('disposeSession')).ok, true);

  const cancelled = bundledHost();
  assert.equal((await cancelled.execute('acceptV7BodyPreviewSettings', native.cases.append.settings.utf8)).ok, true);
  for (const format of formats) {
    assert.equal((await cancelled.execute('acceptV7FolderBaseline', '', { format, present: false })).ok, true);
  }
  const pending = cancelled.execute('renderV7FolderDestinationPreview', capture);
  // The native adapter starts its asynchronous call on the microtask queue.
  await Promise.resolve();
  cancelled.cancel();
  assert.equal((await pending).error.code, 'host_cancelled');
  assert.equal((await cancelled.execute('disposeSession')).ok, true);
});

test('the aggregate baseline boundary keeps the 64 KiB individual file guard', async () => {
  const host = bundledHost();
  assert.deepEqual(await host.execute('acceptV7BodyPreviewSettings', native.cases.update.settings.utf8), { ok: true, result: null });
  const accept = (format, bytes) => host.execute('acceptV7FolderBaseline', Buffer.alloc(bytes, 32), { format, present: true });
  assert.equal((await accept('json', 65_537)).error.code, 'invalid_request');
  assert.equal((await accept('json', 65_536)).ok, true);
  assert.equal((await accept('csv', 6_145)).error.code, 'invalid_request');
  assert.equal((await accept('csv', 6_144)).ok, true);
  for (const format of ['markdown', 'bases']) assert.equal((await accept(format, 0)).ok, true);
  const reply = await host.execute('renderV7FolderDestinationPreview', capture);
  assert.equal(reply.ok, true);
  assert.deepEqual(Object.keys(reply.result), formats);
});

test('framed destination transfers a split UTF-8 baseline and returns bounded ordered file chunks', async () => {
  const host = bundledHost();
  const rejected = { ok: false, error: { stage: 'render', code: 'invalid_request', message: 'invalid_request' } };
  const settings = native.cases.append.settings.utf8;
  const previous = Buffer.from(' '.repeat(65_534) + '"é"\n');
  assert.equal((await host.execute('acceptV7FramedFolderSettings', settings)).ok, true);
  const send = (format, data, offset, present, last) =>
    host.execute('acceptV7FolderBaselinePart', data, { format, offset, present, last });

  assert.deepEqual(await send('json', previous.subarray(0, 65_536), 0, true, false), rejected);
  assert.equal((await send('markdown', '', 0, false, true)).ok, true);
  assert.equal((await send('bases', '', 0, true, true)).ok, true);
  assert.deepEqual(await send('json', previous.subarray(0, 65_535), 0, true, false), rejected);
  assert.equal((await send('json', previous.subarray(0, 65_536), 0, true, false)).ok, true);
  assert.deepEqual(await send('json', previous.subarray(65_536), 65_535, true, true), rejected);
  assert.equal((await send('json', previous.subarray(65_536), 65_536, true, true)).ok, true);
  assert.equal((await send('csv', '', 0, false, true)).ok, true);

  const generated = await renderAndroidV7FourFormatPreview(payloadSettings, capture);
  const expected = {
    ...generated,
    bases: Buffer.concat([Buffer.from('\n'), generated.bases]),
    json: Buffer.concat([previous, Buffer.from('\n'), generated.json]),
  };
  const sizes = await host.execute('renderV7FolderDestinationPreview', capture);
  assert.deepEqual(sizes, { ok: true, result: Object.fromEntries(formats.map(format => [format, expected[format].length])) });
  const read = (format, offset, data = '') => host.execute('readV7FolderFile', data, { format, offset });
  assert.deepEqual(await read('json', 0), rejected);
  assert.deepEqual(await read('markdown', 1), rejected);
  assert.deepEqual(await read('markdown', 0, 'x'), rejected);
  for (const format of formats) {
    const chunks = [];
    for (let offset = 0; offset < sizes.result[format]; offset += 65_536) {
      const reply = await read(format, offset);
      assert.equal(reply.ok, true);
      const bytes = Buffer.from(reply.result, 'base64');
      assert.equal(bytes.length, Math.min(65_536, sizes.result[format] - offset));
      chunks.push(bytes);
    }
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected[format]));
    assert.deepEqual(await read(format, 0), rejected);
  }
  assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
});

test('the framed bridge reproduces planned workouts, medical resources and all-connected provenance', async () => {
  const encodedFixture = await fixture('android-v7-planned-medical-provenance-native-preview-v1');
  assert.equal(hash(encodedFixture), '47dbef09da5087521286b791143f0d14a337a97ef2cbf5016b56f6100a5dfcef');
  const qualified = JSON.parse(encodedFixture);
  for (const record of [qualified.settings, qualified.capture, ...Object.values(qualified.previews)]) {
    exact(Buffer.from(record.utf8), record);
  }
  assert.equal(Object.values(qualified.previews).reduce((total, file) => total + file.bytes, 0), 74_277);

  const host = bundledHost();
  assert.equal((await host.execute('acceptV7FramedFolderSettings', qualified.settings.utf8)).ok, true);
  const reply = await host.execute('renderV7FourFormatPreview', qualified.capture.utf8);
  assert.deepEqual(reply, { ok: true, result: Object.fromEntries(formats.map(format => [format, qualified.previews[format].bytes])) });
  for (const format of formats) {
    const file = await host.execute('readV7FolderFile', '', { format, offset: 0 });
    assert.equal(file.ok, true);
    exact(Buffer.from(file.result, 'base64'), qualified.previews[format]);
  }
  assert.equal((await host.execute('disposeSession')).ok, true);

  for (const [saved, facts] of [
    [qualified.settings.utf8.replace('"workouts":"detailed"', '"workouts":"sessions"'), qualified.capture.utf8],
    [qualified.settings.utf8, qualified.capture.utf8.replace('"plannedWorkouts":', '"unknown":[],"plannedWorkouts":')],
  ]) {
    const crossed = bundledHost();
    assert.equal((await crossed.execute('acceptV7FramedFolderSettings', saved)).ok, true);
    assert.equal((await crossed.execute('renderV7FourFormatPreview', facts)).error.code, 'invalid_request');
  }
});

test('the framed bridge reproduces the full detailed native profile including completed workouts', async () => {
  const encodedFixture = await fixture('android-v7-full-detailed-native-preview-v1');
  assert.equal(hash(encodedFixture), 'a4270c19ef63e5d82912eb580470bdb1f968656335402a926c7ac81792934af8');
  const full = JSON.parse(encodedFixture);
  for (const record of [full.settings, full.capture, ...Object.values(full.previews)]) exact(Buffer.from(record.utf8), record);
  assert.equal(full.capture.bytes, 34_066);
  assert.equal(full.previews.json.bytes, 89_438);
  assert.equal(Object.values(full.previews).reduce((total, file) => total + file.bytes, 0), 119_243);

  const host = bundledHost();
  assert.equal((await host.execute('acceptV7FramedFolderSettings', full.settings.utf8)).ok, true);
  const sizes = await host.execute('renderV7FourFormatPreview', full.capture.utf8);
  assert.deepEqual(sizes, { ok: true, result: Object.fromEntries(formats.map(format => [format, full.previews[format].bytes])) });
  for (const format of formats) {
    const chunks = [];
    for (let offset = 0; offset < sizes.result[format]; offset += 65_536) {
      const chunk = await host.execute('readV7FolderFile', '', { format, offset });
      assert.equal(chunk.ok, true);
      const bytes = Buffer.from(chunk.result, 'base64');
      assert.equal(bytes.length, Math.min(65_536, sizes.result[format] - offset));
      chunks.push(bytes);
    }
    exact(Buffer.concat(chunks), full.previews[format]);
  }
  assert.equal((await host.execute('disposeSession')).ok, true);

  const crossed = bundledHost();
  const invalidWorkouts = full.settings.utf8.replace('"workouts":"detailed"', '"workouts":"sessions"');
  assert.notEqual(invalidWorkouts, full.settings.utf8);
  assert.equal((await crossed.execute('acceptV7FramedFolderSettings', invalidWorkouts)).ok, true);
  assert.equal((await crossed.execute('renderV7FourFormatPreview', full.capture.utf8)).error.code, 'invalid_request');
});

test('honors default detail and independent mixed choices on the same full capture', async () => {
  const cases = [
    ['full-default-detail', '4339a453fa5ffca773e5e33248abe317e04a737a00e0d0a0197e20ee6be92ae0', false],
    ['mixed-detail', '98b71b25a08bc8c627eae708d243b67ea7e2060bddff9dea68edff484f49b457', true],
    ['body-expansion-mixed', '084c211539d2fdc695a1e39ace98245e2caeb5e22eed332e46b17c2a43848e68', false],
  ];
  let captureHash;
  for (const [name, digest, framed] of cases) {
    const encoded = await fixture('android-v7-' + name + '-native-preview-v1');
    assert.equal(hash(encoded), digest);
    const sample = JSON.parse(encoded);
    for (const record of [sample.settings, sample.capture, ...Object.values(sample.previews)]) exact(Buffer.from(record.utf8), record);
    captureHash ??= sample.capture.sha256;
    assert.equal(sample.capture.sha256, captureHash);
    const host = bundledHost();
    assert.equal((await host.execute(framed ? 'acceptV7FramedFolderSettings' : 'acceptV7BodyPreviewSettings', sample.settings.utf8)).ok, true);
    const reply = await host.execute('renderV7FourFormatPreview', sample.capture.utf8);
    assert.equal(reply.ok, true, name);
    for (const format of formats) {
      const file = framed ? await host.execute('readV7FolderFile', '', { format, offset: 0 }) : { ok: true, result: reply.result[format] };
      assert.equal(file.ok, true);
      exact(Buffer.from(file.result, 'base64'), sample.previews[format]);
    }
    assert.equal((await host.execute('disposeSession')).ok, true);
  }
});

test('the closed bridge renders Kotlin bytes and file order for all 60 saved mask and primary configurations', async () => {
  const raw = await fixture('android-v7-folder-format-mask-native-v1');
  assert.equal(hash(raw), '4cb4f8a4ee0bd56885263e7b2b36f7a48df20b0520c05f8c43829153b32f6809');
  const matrix = JSON.parse(raw);
  for (const ref of [matrix.capture, matrix.matrix, ...Object.values(matrix.previews)]) exact(Buffer.from(ref.utf8), ref);
  const cases = JSON.parse(matrix.matrix.utf8);
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  assert.equal(cases.length, 60);
  assert.equal(new Set(cases.map(entry => entry.mask)).size, 15);
  for (const { mask, primary, settings, artifacts } of cases) {
    const selected = artifacts.map(artifact => keys[artifact.format]);
    const framed = primary === 'MARKDOWN' || primary === 'CSV';
    const host = bundledHost();
    const op = framed ? 'acceptV7FramedFolderSettings' : 'acceptV7BodyPreviewSettings';
    assert.equal((await host.execute(op, settings)).ok, true);
    const result = await host.execute('renderV7FourFormatPreview', matrix.capture.utf8);
    assert.equal(result.ok, true, mask + '/' + primary);
    assert.deepEqual(Object.keys(result.result), selected);
    for (const { format, byteCount } of artifacts) {
      const key = keys[format];
      if (framed) assert.equal(result.result[key], byteCount);
      const file = framed ? (await host.execute('readV7FolderFile', '', { format: key, offset: 0 })).result : result.result[key];
      exact(Buffer.from(file, 'base64'), matrix.previews[key]);
    }
    assert.equal((await host.execute('disposeSession')).ok, true);
  }

  const { settings } = cases.find(entry => entry.mask === 2 && entry.primary === 'CSV');
  const destination = JSON.stringify({ ...JSON.parse(settings), writeMode: 'APPEND' });
  const host = bundledHost();
  assert.equal((await host.execute('acceptV7FramedFolderSettings', destination)).ok, true);
  const send = (format, text) => host.execute('acceptV7FolderBaselinePart', text, { format, offset: 0, present: true, last: true });
  assert.equal((await send('markdown', 'outside mask')).error.code, 'invalid_request');
  assert.equal((await send('bases', 'prior')).ok, true);
  assert.equal((await send('json', 'outside mask')).error.code, 'invalid_request');
  const result = await host.execute('renderV7FolderDestinationPreview', matrix.capture.utf8);
  assert.deepEqual(result, { ok: true, result: { bases: matrix.previews.bases.bytes + 6 } });
  assert.equal((await host.execute('readV7FolderFile', '', { format: 'json', offset: 0 })).error.code, 'invalid_request');
  const file = await host.execute('readV7FolderFile', '', { format: 'bases', offset: 0 });
  assert.equal(Buffer.from(file.result, 'base64').toString(), 'prior\n' + matrix.previews.bases.utf8);
  assert.equal((await host.execute('disposeSession')).ok, true);
});

test('native folder layout and filename settings leave the selected payload bytes intact', async () => {
  const raw = await fixture('android-v7-folder-path-matrix-native-v1');
  assert.equal(hash(raw), '1194b401218360387228bd849c1be322026d9551b175be1e4146213957f25fa1');
  const matrix = JSON.parse(raw);
  for (const ref of [matrix.capture, matrix.matrix, ...Object.values(matrix.previews)]) exact(Buffer.from(ref.utf8), ref);
  const cases = JSON.parse(matrix.matrix.utf8);
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  assert.equal(cases.length, 60);
  assert.equal(new Set(cases.map(entry => entry.mask)).size, 15);
  const source = Buffer.from(matrix.capture.utf8);
  for (const { settings, artifacts } of cases) {
    const result = await renderAndroidV7FourFormatPreview(Buffer.from(settings), source);
    assert.deepEqual(Object.keys(result), artifacts.map(artifact => keys[artifact.format]));
    for (const { format, byteCount } of artifacts) {
      const key = keys[format];
      assert.equal(result[key].byteLength, byteCount);
      exact(Buffer.from(result[key]), matrix.previews[key]);
    }
  }

  const sample = JSON.parse(cases[0].settings);
  for (const malformed of [{ filenameFormat: false }, { subfolder: [] }, { folderOrganization: 'OTHER' }]) {
    const saved = Buffer.from(JSON.stringify({ ...sample, ...malformed }));
    await assert.rejects(renderAndroidV7FourFormatPreview(saved, source), { message: 'unsupported_body_preview' });
  }
});

test('all saved date formats preserve the Kotlin bytes across three locales', async () => {
  const raw = await fixture('android-v7-folder-date-locale-native-v1');
  assert.equal(hash(raw), '20a6d9318193148463f4f477aea24a20d1faf6701871000383d85eb31edab903');
  const cases = JSON.parse(raw);
  assert.equal(cases.length, 24);
  assert.equal(new Set(cases.map(({ locale, dateFormat }) => locale + '/' + dateFormat)).size, 24);
  const earlier = JSON.parse(await fixture('android-v7-folder-path-matrix-native-v1'));
  const source = Buffer.from(earlier.capture.utf8);
  assert.equal(hash(source), '41b83ecb7c52bdb9268d9bc2e5888bd20cd1bfa1fd44d1adfd5f86ebe912bc96');
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  const localized = new Set(['US_LONG', 'EU_LONG', 'FRIENDLY']);
  for (const { settings, dateFormat, displayDates, artifacts } of cases) {
    const configuration = JSON.parse(settings);
    if (localized.has(dateFormat)) configuration.localizedDisplayDates = displayDates;
    const actual = await renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(configuration)), source);
    assert.deepEqual(Object.keys(actual), artifacts.map(({ format }) => keys[format]));
    for (const { format, byteCount, sha256 } of artifacts) {
      const note = `${dateFormat}/${format}/${displayDates['2026-03-15']}`;
      assert.equal(actual[keys[format]].byteLength, byteCount, note);
      assert.equal(hash(actual[keys[format]]), sha256, note);
    }
  }

  const base = JSON.parse(cases[0].settings);
  const ownerDay = '2026-03-15';
  for (const [dateFormat, localizedDisplayDates] of [
    ['UNKNOWN', undefined], ['FRIENDLY', undefined], ['FRIENDLY', {}],
    ['FRIENDLY', { [ownerDay]: '' }], ['FRIENDLY', { [ownerDay]: 'line\nbreak' }],
    ['FRIENDLY', { [ownerDay]: 'x'.repeat(257) }], ['FRIENDLY', { [ownerDay]: 'Sun, Mar 15, 2026' }],
    ['US_SHORT', { [ownerDay]: '03/15/2026' }],
  ]) {
    const settings = { ...base, formatCustomization: { ...base.formatCustomization, dateFormat }, localizedDisplayDates };
    await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(settings)), source),
      { message: 'unsupported_body_preview' });
  }
});

async function assertBundledFolderArtifacts(configuration, capture, artifacts, framed, context) {
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  const host = bundledHost();
  const accept = framed ? 'acceptV7FramedFolderSettings' : 'acceptV7BodyPreviewSettings';
  assert.equal((await host.execute(accept, JSON.stringify(configuration))).ok, true, context);
  const reply = await host.execute('renderV7FourFormatPreview', capture);
  assert.equal(reply.ok, true, context);
  assert.deepEqual(Object.keys(reply.result), artifacts.map(({ format }) => keys[format]), context);
  for (const { format, byteCount, sha256 } of artifacts) {
    const key = keys[format];
    const note = context + '/' + format;
    const chunks = [];
    if (framed) {
      assert.equal(reply.result[key], byteCount, note);
      for (let offset = 0; offset < byteCount; offset += 65_536) {
        const file = await host.execute('readV7FolderFile', '', { format: key, offset });
        assert.equal(file.ok, true, note);
        const bytes = Buffer.from(file.result, 'base64');
        assert.equal(bytes.length, Math.min(65_536, byteCount - offset), note);
        chunks.push(bytes);
      }
    } else {
      chunks.push(Buffer.from(reply.result[key], 'base64'));
    }
    const output = Buffer.concat(chunks);
    assert.equal(output.length, byteCount, note);
    assert.equal(hash(output), sha256, note);
  }
  assert.equal((await host.execute('disposeSession')).ok, true, context);
}

test('all saved clock styles preserve Kotlin bytes in mixed and detailed exports across three locales', async () => {
  const raw = await fixture('android-v7-folder-time-locale-native-v1');
  assert.equal(hash(raw), 'e0950c477a92333a07816a7a562569497191dad552577184e0ae42714a9c15bc');
  const cases = JSON.parse(raw);
  assert.equal(cases.length, 24);
  assert.equal(new Set(cases.map(({ locale, detail, timeFormat }) => [locale, detail, timeFormat].join('/'))).size, 24);
  const captured = JSON.parse(await fixture('android-v7-folder-path-matrix-native-v1')).capture;
  const source = Buffer.from(captured.utf8);
  assert.equal(hash(source), '41b83ecb7c52bdb9268d9bc2e5888bd20cd1bfa1fd44d1adfd5f86ebe912bc96');
  for (const { settings, locale, detail, dateFormat, displayDates, timeFormat, clockPeriods, artifacts } of cases) {
    const configuration = JSON.parse(settings);
    if (dateFormat === 'FRIENDLY') configuration.localizedDisplayDates = displayDates;
    if (timeFormat.startsWith('HOUR_12')) configuration.localizedClockPeriods = clockPeriods;
    const context = [locale, detail, timeFormat].join('/');
    await assertBundledFolderArtifacts(configuration, captured.utf8, artifacts, detail === 'detailed', context);
  }

  const base = JSON.parse(cases[0].settings);
  for (const [timeFormat, localizedClockPeriods] of [
    ['UNKNOWN', undefined], ['HOUR_12', undefined], ['HOUR_12_SECONDS', { am: 'AM' }],
    ['HOUR_12', { am: 'AM', pm: 'PM', other: 'extra' }], ['HOUR_12', { am: 'AM', pm: '\n' }],
    ['HOUR_12', { am: 'AM', pm: 'x'.repeat(65) }], ['HOUR_24', { am: 'AM', pm: 'PM' }],
  ]) {
    const settings = { ...base, formatCustomization: { ...base.formatCustomization, timeFormat }, localizedClockPeriods };
    await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(settings)), source),
      { message: 'unsupported_body_preview' });
  }
});


test('metric and imperial settings preserve format-specific Kotlin units and source timestamps', async () => {
  const raw = await fixture('android-v7-folder-units-native-v1');
  assert.equal(hash(raw), '5eedbf8cee3030d35cdf9aaa0dc8bd467d21afc7a244081d67d58b9b6747cc12');
  const cases = JSON.parse(raw);
  assert.equal(cases.length, 8);
  assert.equal(new Set(cases.map(({ locale, detail, unitPreference }) => [locale, detail, unitPreference].join('/'))).size, 8);
  const capture = JSON.parse(await fixture('android-v7-folder-path-matrix-native-v1')).capture.utf8;
  assert.equal(hash(capture), '41b83ecb7c52bdb9268d9bc2e5888bd20cd1bfa1fd44d1adfd5f86ebe912bc96');
  for (const { settings, locale, detail, dateFormat, displayDates, timeFormat, clockPeriods, unitPreference, artifacts } of cases) {
    const configuration = JSON.parse(settings);
    if (dateFormat === 'FRIENDLY') configuration.localizedDisplayDates = displayDates;
    if (timeFormat.startsWith('HOUR_12')) configuration.localizedClockPeriods = clockPeriods;
    const context = [locale, detail, unitPreference].join('/');
    await assertBundledFolderArtifacts(configuration, capture, artifacts, detail === 'detailed', context);
  }

  const settings = JSON.parse(cases[0].settings);
  for (const preference of ['imperial', 'OTHER', 1, null]) {
    settings.formatCustomization.unitPreference = preference;
    await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(settings)), Buffer.from(capture)),
      { message: 'unsupported_body_preview' });
  }
});

test('saved frontmatter matches Kotlin ordering, sparse defaults, and the Markdown metadata switch', async () => {
  const raw = await fixture('android-v7-folder-frontmatter-native-v1');
  assert.equal(hash(raw), 'd25fff2e47d0780f03697e2288dc6eb2a47aac21a7f23198d338b833b2e8e40d');
  const cases = JSON.parse(raw);
  assert.equal(cases.length, 16);
  assert.equal(new Set(cases.map(({ detail, frontmatterPolicy, includeMetadata }) =>
    [detail, frontmatterPolicy, includeMetadata].join('/'))).size, 16);
  const capture = JSON.parse(await fixture('android-v7-folder-path-matrix-native-v1')).capture.utf8;
  assert.equal(hash(capture), '41b83ecb7c52bdb9268d9bc2e5888bd20cd1bfa1fd44d1adfd5f86ebe912bc96');
  for (const { settings, detail, dateFormat, displayDates, timeFormat, clockPeriods, frontmatterPolicy, includeMetadata, artifacts } of cases) {
    const configuration = JSON.parse(settings);
    if (dateFormat === 'FRIENDLY') configuration.localizedDisplayDates = displayDates;
    if (timeFormat.startsWith('HOUR_12')) configuration.localizedClockPeriods = clockPeriods;
    await assertBundledFolderArtifacts(configuration, capture, artifacts, detail === 'detailed',
      [detail, frontmatterPolicy, includeMetadata].join('/'));
  }

  const camel = cases.find(({ detail, frontmatterPolicy, includeMetadata }) =>
    detail === 'mixed' && frontmatterPolicy === 'camel' && includeMetadata);
  const saved = JSON.parse(camel.settings);
  assert.ok(Buffer.byteLength(JSON.stringify(saved)) < 16_384);
  assert.ok(Buffer.byteLength(JSON.stringify(saved, null, 4)) > 16_384);
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  const missing = { markdown: null, bases: null, json: null, csv: null };
  for (const writeMode of ['APPEND', 'UPDATE']) {
    const settings = Buffer.from(JSON.stringify({ ...saved, writeMode }));
    const output = await renderAndroidV7FolderDestinationPreview(settings, Buffer.from(capture), missing);
    for (const { format, byteCount, sha256 } of camel.artifacts) {
      assert.equal(output[keys[format]].byteLength, byteCount, writeMode + '/' + format);
      assert.equal(hash(output[keys[format]]), sha256, writeMode + '/' + format);
    }
  }

  for (const frontmatterConfig of [
    null, { includeType: 'false' }, { keyStyle: 'OTHER' }, { fields: [{}] }, { customFields: { bad: [] } },
    { placeholderFields: [false] },
  ]) {
    const settings = { ...saved, formatCustomization: { ...saved.formatCustomization, frontmatterConfig } };
    await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(settings)), Buffer.from(capture)),
      { message: 'unsupported_body_preview' });
  }
});

test('saved Markdown templates match Kotlin metadata, summaries, detail sections and literal conditionals', async () => {
  const raw = await fixture('android-v7-folder-markdown-template-native-v1');
  assert.equal(hash(raw), '6d7c143ed244668c911325374e382b926ebb0b20577fb0e725bf7ef2502f3e9b');
  const cases = JSON.parse(raw);
  assert.equal(cases.length, 20);
  assert.equal(new Set(cases.map(({ detail, templatePolicy, includeMetadata }) =>
    [detail, templatePolicy, includeMetadata].join('/'))).size, 20);
  const capture = JSON.parse(await fixture('android-v7-folder-path-matrix-native-v1')).capture.utf8;
  assert.equal(hash(capture), '41b83ecb7c52bdb9268d9bc2e5888bd20cd1bfa1fd44d1adfd5f86ebe912bc96');
  for (const { settings, detail, dateFormat, displayDates, timeFormat, clockPeriods, templatePolicy, includeMetadata, artifacts } of cases) {
    const configuration = JSON.parse(settings);
    if (dateFormat === 'FRIENDLY') configuration.localizedDisplayDates = displayDates;
    if (timeFormat.startsWith('HOUR_12')) configuration.localizedClockPeriods = clockPeriods;
    await assertBundledFolderArtifacts(configuration, capture, artifacts, detail === 'detailed',
      [detail, templatePolicy, includeMetadata].join('/'));
  }

  const saved = JSON.parse(cases.find(({ detail, templatePolicy }) => detail === 'mixed' && templatePolicy === 'stock').settings);
  const markdownOnly = { ...saved, exportFormat: 'MARKDOWN', exportFormats: ['MARKDOWN'], includeMetadata: false };
  const configure = markdownTemplate => Buffer.from(JSON.stringify({
    ...markdownOnly, formatCustomization: { ...markdownOnly.formatCustomization, markdownTemplate },
  }));
  const sparse = Buffer.from('{"date":"2026-03-15","body":{"weight":75.5}}');
  const customTemplate = '$& {{#sleep}}no sleep{{/sleep}}{{#body}}{{body_metrics}}{{/body}}{{#missing}}literal{{/missing}}';
  const result = await renderAndroidV7FourFormatPreview(configure({ style: 'CUSTOM', customTemplate }), sparse);
  assert.equal(Buffer.from(result.markdown).toString(), '$& - **Weight:** 75.5 kg\n{{#missing}}literal{{/missing}}');

  const references = new Map([
    ['planned_workouts', 'Planned {{medical_resources_metrics}}'],
    ['medical_resources', '$& then {{workout_list}}'],
    ['workouts', 'workout {{planned_workout_list}}'],
  ]);
  assert.equal(renderV7CustomMarkdown('{{planned_workout_list}}', '2026-03-15', references, '', 20_000),
    'Planned $& then workout {{planned_workout_list}}');

  const oversized = { style: 'CUSTOM', customTemplate: '{{metrics}}'.repeat(1000) };
  const basesOnly = { ...saved, exportFormat: 'OBSIDIAN_BASES', exportFormats: ['OBSIDIAN_BASES'],
    formatCustomization: { ...saved.formatCustomization, markdownTemplate: oversized } };
  const bases = await renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(basesOnly)), Buffer.from(capture));
  const control = cases.find(({ detail, templatePolicy }) => detail === 'mixed' && templatePolicy === 'stock');
  assert.equal(hash(bases.bases), control.artifacts.find(({ format }) => format === 'OBSIDIAN_BASES').sha256);

  for (const template of [
    { style: 'UNKNOWN' }, { bulletStyle: '?' }, { useEmoji: 1 }, { sectionHeaderLevel: -1 }, oversized,
  ]) {
    await assert.rejects(renderAndroidV7FourFormatPreview(configure(template), Buffer.from(capture)),
      { message: 'unsupported_body_preview' });
  }
});

test('Kotlin-filtered category and metric captures preserve exact output through the bundled renderer', async () => {
  const raw = await fixture('android-v7-folder-native-selection-v1');
  assert.equal(hash(raw), '2cf8a29a32f757cae866425ee69614a8df84c4c1d3294f421d4a168f53c55978');
  const { matrix, captures } = JSON.parse(raw);
  assert.equal(hash(matrix.utf8), matrix.sha256);
  const cases = JSON.parse(matrix.utf8);
  assert.equal(cases.length, 8);
  assert.equal(Object.keys(captures).length, 6);
  assert.equal(new Set(cases.map(({ policy, detailed }) => [policy, detailed].join('/'))).size, 8);
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  for (const { settings, policy, detailed, captureFile, artifacts, previewedDateCount, visibleDayCount } of cases) {
    if (policy === 'empty') {
      assert.equal(previewedDateCount, 0);
      assert.equal(visibleDayCount, 0);
      assert.equal(captureFile, undefined);
      assert.equal(artifacts, undefined);
      continue;
    }
    const capture = captures[captureFile];
    assert.equal(hash(capture.utf8), capture.sha256);
    assert.equal(Buffer.byteLength(capture.utf8), capture.bytes);
    const context = [policy, detailed].join('/');
    const configuration = JSON.parse(settings);
    await assertBundledFolderArtifacts(configuration, capture.utf8, artifacts, false, context);
    const destination = { ...configuration, writeMode: 'UPDATE' };
    const output = await renderAndroidV7FolderDestinationPreview(
      Buffer.from(JSON.stringify(destination)), Buffer.from(capture.utf8), { markdown: null, bases: null, json: null, csv: null });
    for (const { format, byteCount, sha256 } of artifacts) {
      assert.equal(output[keys[format]].byteLength, byteCount, context + '/' + format);
      assert.equal(hash(output[keys[format]]), sha256, context + '/' + format);
    }
  }

  const control = cases.find(({ policy }) => policy === 'metric');
  const settings = JSON.parse(control.settings);
  const source = Buffer.from(captures[control.captureFile].utf8);
  for (const malformed of [
    { dataTypes: { body: 0 } }, { dataTypes: { unknown: false } }, { metricSelection: { enabledMetrics: [3] } },
    { metricSelection: { nativeDetailMetricIds: ['weight'] } }, { metricSelection: { enabledMetrics: 'steps' } },
    { metricSelection: { unexpected: [] } },
  ]) {
    await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify({ ...settings, ...malformed })), source),
      { message: 'unsupported_body_preview' });
  }
});

test('each nonempty native range day compares through a separate bundled session', async () => {
  const raw = await fixture('android-v7-native-three-day-folder-v1');
  assert.equal(hash(raw), '14b4fb5afba6483635617a10d2345f39ff3b5118ed80d1e287a3b4470a960149');
  const { matrix, captures } = JSON.parse(raw);
  assert.equal(hash(matrix.utf8), matrix.sha256);
  const days = JSON.parse(matrix.utf8);
  assert.deepEqual(days.map(({ date }) => date), ['2026-03-15', '2026-03-13']);
  assert.equal(Object.keys(captures).length, 2);
  assert.equal(new Set(days.flatMap(({ artifacts }) => artifacts.map(({ relativePath }) => relativePath))).size, 8);
  for (const { date, settings, captureFile, artifacts } of days) {
    const capture = captures[captureFile];
    assert.equal(hash(capture.utf8), capture.sha256);
    assert.equal(Buffer.byteLength(capture.utf8), capture.bytes);
    assert.equal(JSON.parse(capture.utf8).date, date);
    await assertBundledFolderArtifacts(JSON.parse(settings), capture.utf8, artifacts, false, date);
  }
});

test('native folder owner dates and exact source offsets survive daylight changes and non-hour offsets', async () => {
  const raw = await fixture('android-v7-native-zone-folder-v1');
  assert.equal(hash(raw), '19918dfe676cdc34c34ebd35eceffa0719ccff055d4dddb0f25304e61004e6d0');
  const { matrix, captures } = JSON.parse(raw);
  assert.equal(hash(matrix.utf8), matrix.sha256);
  assert.equal(Buffer.byteLength(matrix.utf8), matrix.bytes);
  const cases = JSON.parse(matrix.utf8);
  assert.deepEqual(cases.map(({ case: name, zone, ownerDate, elapsedSeconds }) =>
    [name, zone, ownerDate, elapsedSeconds]), [
    ['spring-forward', 'America/New_York', '2026-03-08', 3600],
    ['fall-back', 'America/New_York', '2026-11-01', 3600],
    ['non-hour', 'Asia/Kathmandu', '2026-03-07', 6300],
  ]);
  assert.equal(Object.keys(captures).length, cases.length);
  for (const { case: name, ownerDate, settings, captureFile, artifacts } of cases) {
    const capture = captures[captureFile];
    assert.equal(hash(capture.utf8), capture.sha256);
    assert.equal(Buffer.byteLength(capture.utf8), capture.bytes);
    assert.equal(JSON.parse(capture.utf8).date, ownerDate);
    assert.equal(artifacts.length, 4);
    for (const { relativePath } of artifacts) {
      assert.ok(relativePath.startsWith(`health/${ownerDate.slice(0, 4)}/${ownerDate.slice(5, 7)}/day-${ownerDate}`));
    }
    await assertBundledFolderArtifacts(JSON.parse(settings), capture.utf8, artifacts, false, name);
  }
});

test('native non-UTC Append and Update preserve destination bytes through the bundled host', async () => {
  const raw = await fixture('android-v7-native-zone-existing-folder-v1');
  const source = await fixture('android-v7-native-zone-folder-v1');
  assert.equal(hash(raw), 'c5b143872082473e50007c4b832cd3d00c35f64139c851e3c7819c4be9f3e98f');
  const { captureFixtureSha256, matrix } = JSON.parse(raw);
  assert.equal(hash(source), captureFixtureSha256);
  exact(Buffer.from(matrix.utf8), matrix);
  const rows = JSON.parse(matrix.utf8);
  const { captures } = JSON.parse(source);
  assert.deepEqual(rows.map(({ case: name, mode }) => [name, mode]),
    ['spring-forward', 'fall-back', 'non-hour'].flatMap(name =>
      ['APPEND', 'UPDATE'].map(mode => [name, mode])));
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  for (const { case: name, mode, ownerDate, captureFile, settings, baseline, artifacts } of rows) {
    const capture = Buffer.from(captures[captureFile].utf8);
    exact(capture, captures[captureFile]);
    assert.equal(JSON.parse(capture.toString()).date, ownerDate);
    assert.equal(JSON.parse(settings).writeMode, mode);
    assert.equal(baseline.JSON === '', name === 'fall-back');
    assert.equal(baseline.CSV === null, name === 'non-hour');

    const host = bundledHost();
    assert.deepEqual(await host.execute('acceptV7BodyPreviewSettings', settings), { ok: true, result: null });
    for (const [format, text] of Object.entries(baseline)) {
      const reply = await host.execute('acceptV7FolderBaseline', text ?? '', { format: keys[format], present: text !== null });
      assert.deepEqual(reply, { ok: true, result: null });
    }
    const reply = await host.execute('renderV7FolderDestinationPreview', capture);
    assert.equal(reply.ok, true);
    assert.deepEqual(Object.keys(reply.result), formats);
    assert.equal(artifacts.length, 4);
    for (const artifact of artifacts) {
      assert.ok(artifact.relativePath.includes(`/day-${ownerDate}`));
      exact(Buffer.from(reply.result[keys[artifact.format]], 'base64'), artifact);
    }
    assert.deepEqual(await host.execute('disposeSession'), { ok: true, result: null });
  }
});

test('an edited destination produces the Kotlin publication bytes for the second snapshot', async () => {
  const editedBytes = await fixture('android-v7-native-zone-edited-folder-v1');
  assert.equal(hash(editedBytes), 'd1349e0e7c3b105ffc8f89fb307419b132b949aeae36f64077486133d834b386');
  const beforeBytes = await fixture('android-v7-native-zone-existing-folder-v1');
  const edited = JSON.parse(editedBytes);
  const before = JSON.parse(beforeBytes);
  const source = await fixture('android-v7-native-zone-folder-v1');
  assert.equal(hash(beforeBytes), edited.beforeFixtureSha256);
  assert.equal(hash(source), before.captureFixtureSha256);
  for (const { matrix } of [before, edited]) exact(Buffer.from(matrix.utf8), matrix);
  const oldRows = JSON.parse(before.matrix.utf8);
  const newRows = JSON.parse(edited.matrix.utf8);
  const { captures } = JSON.parse(source);
  const keys = { MARKDOWN: 'markdown', OBSIDIAN_BASES: 'bases', JSON: 'json', CSV: 'csv' };
  assert.deepEqual(newRows.map(({ case: name, mode }) => [name, mode]), [['fall-back', 'UPDATE'], ['non-hour', 'APPEND']]);

  for (const row of newRows) {
    const prior = oldRows.find(candidate => candidate.case === row.case && candidate.mode === row.mode);
    assert.equal(row.captureFile, prior.captureFile);
    assert.equal(row.settings, prior.settings);
    assert.equal(row.ownerDate, prior.ownerDate);
    const capture = Buffer.from(captures[row.captureFile].utf8);
    exact(capture, captures[row.captureFile]);

    const outputs = [];
    for (const { baseline, artifacts } of [prior, row]) {
      const destination = Object.fromEntries(Object.entries(baseline).map(([format, text]) =>
        [keys[format], text === null ? null : Buffer.from(text)]));
      const result = await renderAndroidV7FolderDestinationPreview(Buffer.from(row.settings), capture, destination);
      for (const artifact of artifacts) exact(result[keys[artifact.format]], artifact);
      outputs.push(result);
    }
    const [preview, publication] = outputs;
    assert.notDeepEqual(publication.markdown, preview.markdown);
    assert.match(Buffer.from(publication.markdown).toString(), /Edited after preview\./);
    if (row.mode === 'UPDATE') {
      assert.equal(prior.baseline.JSON, '');
      assert.notEqual(row.baseline.JSON, '');
      assert.deepEqual(publication.json, preview.json);
    } else {
      assert.equal(prior.baseline.CSV, null);
      assert.deepEqual(Buffer.from(publication.csv), Buffer.concat([Buffer.from(row.baseline.CSV + '\n'), preview.csv]));
    }
  }
});
