import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  AndroidV7BodyJsonPreviewFailure,
  renderAndroidV7BodyJsonPreview,
} from '../dist/operations/internal/android-v7-body-json-preview.js';

const pinned = await readFile(new URL('./fixtures/android-v7-body-native-preview-v1.json', import.meta.url));
const fixture = JSON.parse(pinned);
const settings = Buffer.from(fixture.settings.utf8);
const captured = Buffer.from(fixture.capture.utf8);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const decoded = bytes => JSON.parse(Buffer.from(bytes).toString('utf8'));
const invalid = { name: AndroidV7BodyJsonPreviewFailure.name, message: 'unsupported_body_preview' };

test('replays the independent Kotlin v7 Body preview byte for byte', async () => {
  assert.equal(hash(pinned), 'b46c757d1191b177cfaa98cfcfed21e9d79b55d91ebe42e74b071d756fef7be9');
  assert.equal(fixture.schema, 'healthmd.synthetic_android_analytical_v7_body_preview');
  assert.equal(fixture.version, 1);
  assert.equal(fixture.source_commit, 'bd516a28da3478f0d9dabe1a5a8527c8627b3302');
  for (const key of ['settings', 'capture', 'preview_v7', 'preview_v5_summary']) {
    const item = fixture[key];
    assert.equal(Buffer.byteLength(item.utf8), item.byte_count);
    assert.equal(hash(item.utf8), item.sha256);
  }
  const result = await renderAndroidV7BodyJsonPreview(settings, captured);
  assert.equal(result.byteLength, 7943);
  assert.equal(hash(result), 'f5b7b52ae70780d857aefd5b10d2e734e8c60acc2f476acb0a44128e40b2e669');
  assert.deepEqual(Buffer.from(result), Buffer.from(fixture.preview_v7.utf8));
  assert.equal(decoded(fixture.preview_v5_summary.utf8).schemaProfile, 'android-analytical-v5');
  assert.equal(decoded(fixture.preview_v5_summary.utf8).body.weightSamples, undefined);
});

test('derives the changed summary, record order, source offsets and exact fractional time', async () => {
  const capture = {
    date: '2026-11-01',
    body: {
      weight: 80.5,
      bodyFatPercentage: 0.25,
      weightSamples: [{
        time: '2026-11-01T06:00',
        value: 80.5,
        context: { z: 'last', a: 'first' },
        exactTime: { epochSecond: 1793527200, nano: 1000000, offset: '-04:00' },
        identity: { origin: 'synthetic', lastModified: { epochSecond: 1793527200, nano: 0 } },
      }, {
        time: '2026-11-01T06:01:04.120',
        value: 81.5,
        exactTime: { epochSecond: 1793527200, nano: 0, offset: '-05:00' },
      }],
    },
  };
  const bytes = await renderAndroidV7BodyJsonPreview(settings, Buffer.from(JSON.stringify(capture)));
  const result = decoded(bytes);
  assert.equal(result.date, '2026-11-01');
  assert.equal(result.body.weight, 80.5);
  assert.equal(result.body.bodyFatPercent, 25);
  assert.match(Buffer.from(bytes).toString('utf8'), /"bodyFatPercent": 25\.0/u);
  const [first, second] = result.body.weightSamples;
  assert.equal(first.timestamp, '2026-11-01T06:00:00');
  assert.deepEqual(Object.keys(first.context), ['a', 'z']);
  assert.equal(first.exactTime.iso8601, '2026-11-01T06:00:00.001-04:00');
  assert.equal(first.identity.isSynthetic, false);
  assert.equal(first.identity.lastModified.iso8601, '2026-11-01T10:00:00Z');
  assert.equal(first.identity.lastModified.offset, null);
  assert.equal(second.timestamp, '2026-11-01T06:01:04.12');
  assert.equal(second.exactTime.iso8601, '2026-11-01T05:00-05:00');
});

test('rejects alternate authority, unsupported facts, duplicates and oversized inputs', async () => {
  const changedSettings = replacement => Buffer.from(fixture.settings.utf8.replace('"body":"detailed"', replacement));
  await assert.rejects(renderAndroidV7BodyJsonPreview(changedSettings('"body":"summary"'), captured), invalid);
  await assert.rejects(renderAndroidV7BodyJsonPreview(changedSettings('"body":"detailed","activity":"detailed"'), captured), invalid);
  const unknown = fixture.capture.utf8.replace('"body":', '"enginePin":null,"body":');
  const duplicate = fixture.capture.utf8.replace('"date":', '"date":"2026-01-01","date":');
  for (const bad of [unknown, duplicate,
    fixture.capture.utf8.replace('"-04:00"', '"+18:01"'),
    fixture.capture.utf8.replace('"2026-03-15"', '"2026-02-30"'),
    fixture.capture.utf8.replace('"weight":75.5', '"weight":1E3'),
    '{"date":"2026-03-15","body":{"weight":1.0}}',
  ]) await assert.rejects(renderAndroidV7BodyJsonPreview(settings, Buffer.from(bad)), invalid);
  await assert.rejects(renderAndroidV7BodyJsonPreview(settings, Buffer.alloc(16385)), invalid);
});
