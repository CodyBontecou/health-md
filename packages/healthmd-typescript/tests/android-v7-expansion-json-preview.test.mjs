import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { renderAndroidV7ExpansionJsonPreview } from '../dist/operations/internal/android-v7-expansion-json-preview.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const data = await readFile(new URL('./fixtures/android-v7-three-group-native-preview-v1.json', import.meta.url));
const corpus = JSON.parse(data);
const settings = Buffer.from(corpus.settings.utf8);
const capture = Buffer.from(corpus.capture.utf8);
const decode = value => JSON.parse(Buffer.from(value).toString('utf8'));

test('three-group detailed preview matches both native Kotlin captures byte for byte', async () => {
  assert.equal(hash(data), '2f1df1664ae85de2da4e63de33149f3e3b0324850d80670125c3ee5c38262c43');
  assert.equal(corpus.schema, 'healthmd.synthetic_android_analytical_v7_expansion_preview');
  assert.equal(corpus.source_commit, 'fb2021eccc18f2597990190e49a8902ed866b354');
  for (const key of ['settings', 'capture', 'preview_v7', 'preview_v5_summary']) {
    assert.equal(Buffer.byteLength(corpus[key].utf8), corpus[key].byte_count);
    assert.equal(hash(corpus[key].utf8), corpus[key].sha256);
  }
  const rendered = await renderAndroidV7ExpansionJsonPreview(settings, capture);
  assert.equal(rendered.length, 24471);
  assert.equal(hash(rendered), '918c0632af55c3f40c1c6a38419ff6c11c71fdccb9fe7937b99139629d13286f');
  assert.deepEqual(Buffer.from(rendered), Buffer.from(corpus.preview_v7.utf8));
  const preview = decode(rendered);
  assert.equal(preview.activity.floorsSamples.length, 1);
  assert.equal(preview.body.weightSamples.length, 1);
  assert.equal(preview.nutrition.hydrationSamples.length, 1);
  const historical = decode(corpus.preview_v5_summary.utf8);
  assert.equal(historical.schemaProfile, 'android-analytical-v5');
  assert.equal(historical.nutrition.hydrationSamples, undefined);
});

test('derives activity aliases, a historical whole step count, and Kotlin half-even nutrient rounding', async () => {
  const modified = Buffer.from('{"date":"2026-05-11","activity":{"walkingRunningDistance":1250.0,"cyclingDistance":1125.0,"stepSamples":[{"time":"2026-05-11T10:15","value":123.9}]},"nutrition":{"vitaminB6":1.125,"copper":0.0625}}');
  const actual = decode(await renderAndroidV7ExpansionJsonPreview(settings, modified));
  assert.equal(actual.date, '2026-05-11');
  assert.equal(actual.activity.walkingRunningDistanceKm, 1.25);
  assert.equal(actual.activity.stepSamples[0].value, 123);
  assert.equal(actual.cyclingPerformance.cycling_km, 1.12);
  assert.equal(actual.vitamins.vitamin_b6_mg, 1.12);
  assert.equal(actual.minerals.copper_mg, 0.062);
});

test('rejects a different saved detail policy and capture shape', async () => {
  const failure = { name: 'AndroidV7BodyJsonPreviewFailure', message: 'unsupported_body_preview' };
  await assert.rejects(renderAndroidV7ExpansionJsonPreview(Buffer.from(corpus.settings.utf8.replace('"nutrition":"detailed"', '"nutrition":"summary"')), capture), failure);
  await assert.rejects(renderAndroidV7ExpansionJsonPreview(settings, Buffer.from(corpus.capture.utf8.replace('"activity":', '"pin":null,"activity":'))), failure);
  await assert.rejects(renderAndroidV7ExpansionJsonPreview(settings, Buffer.from(corpus.capture.utf8.replace('"calcium":', '"calcium":1.0,"calcium":'))), failure);
});
