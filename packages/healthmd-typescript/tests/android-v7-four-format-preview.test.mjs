import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { renderAndroidV7FourFormatPreview } from '../dist/operations/internal/android-v7-four-format-preview.js';

const raw = await readFile(new URL('./fixtures/android-v7-four-format-native-preview-v1.json', import.meta.url));
const fixture = JSON.parse(raw);
const settings = Buffer.from(fixture.settings.utf8);
const capture = Buffer.from(fixture.capture.utf8);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('reproduces all four ordered native v7 previews from the same captured Kotlin facts', async () => {
  assert.equal(hash(raw), '99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27');
  assert.equal(fixture.schema, 'healthmd.synthetic_android_analytical_v7_four_format_preview');
  for (const item of [fixture.settings, fixture.capture, ...Object.values(fixture.previews), ...Object.values(fixture.summary_control)]) {
    assert.equal(Buffer.byteLength(item.utf8), item.bytes);
    assert.equal(hash(item.utf8), item.sha256);
  }
  const actual = await renderAndroidV7FourFormatPreview(settings, capture);
  assert.deepEqual(Object.keys(actual), ['markdown', 'bases', 'json', 'csv']);
  for (const [name, value] of Object.entries(actual)) {
    const expected = fixture.previews[name];
    assert.equal(value.byteLength, expected.bytes, name);
    assert.equal(hash(value), expected.sha256, name);
    assert.deepEqual(Buffer.from(value), Buffer.from(expected.utf8), name);
  }
  assert.equal(fixture.summary_control.bases.utf8, fixture.previews.bases.utf8);
  assert.match(fixture.summary_control.csv.utf8, /Metadata,Schema Profile,android-analytical-v5,,/u);
  assert.doesNotMatch(fixture.summary_control.csv.utf8, /Weight Sample/u);
});

test('reproduces the four native v7 writer files with Markdown metadata enabled', async () => {
  const rawMetadata = await readFile(new URL('./fixtures/android-v7-metadata-native-writer-v1.json', import.meta.url));
  const metadata = JSON.parse(rawMetadata);
  assert.equal(hash(rawMetadata), '900c2d1e6e338e6cb27976bf58485b61cc1b0e0beaea2ace64e5afa9a8ae697a');
  assert.equal(metadata.schema, 'healthmd.synthetic_android_analytical_v7_metadata_writer');
  assert.equal(metadata.base_fixture_sha256, hash(raw));
  for (const item of [metadata.settings, metadata.markdown]) {
    assert.equal(Buffer.byteLength(item.utf8), item.bytes);
    assert.equal(hash(item.utf8), item.sha256);
  }
  const { includeMetadata, ...defaultSettings } = JSON.parse(fixture.settings.utf8);
  assert.equal(includeMetadata, false);
  assert.deepEqual(JSON.parse(metadata.settings.utf8), defaultSettings);

  const actual = await renderAndroidV7FourFormatPreview(Buffer.from(metadata.settings.utf8), capture);
  assert.deepEqual(Object.keys(actual), ['markdown', 'bases', 'json', 'csv']);
  for (const [name, bytes] of Object.entries(actual)) {
    const expected = name === 'markdown' ? metadata.markdown : fixture.previews[name];
    assert.deepEqual(Buffer.from(bytes), Buffer.from(expected.utf8), name);
  }
});

test('matches all four native five-group files including Heart and Vitals records and aliases', async () => {
  const raw = await readFile(new URL('./fixtures/android-v7-heart-vitals-native-preview-v1.json', import.meta.url));
  assert.equal(hash(raw), 'cb7d6baaa0b0941d234bb44622937cca95e3728eb467e5d65f531baaa97cc035');
  const cardiac = JSON.parse(raw);
  for (const item of [cardiac.capture, cardiac.settings, ...Object.values(cardiac.previews)]) {
    assert.equal(Buffer.byteLength(item.utf8), item.bytes);
    assert.equal(hash(item.utf8), item.sha256);
  }
  const capture = Buffer.from(cardiac.capture.utf8);
  const outputs = await renderAndroidV7FourFormatPreview(Buffer.from(cardiac.settings.utf8), capture);
  assert.deepEqual(Object.keys(outputs), ['markdown', 'bases', 'json', 'csv']);
  for (const [format, bytes] of Object.entries(outputs)) {
    assert.deepEqual(Buffer.from(bytes), Buffer.from(cardiac.previews[format].utf8), format);
  }
  const parsed = JSON.parse(cardiac.settings.utf8);
  parsed.detailOverrides.vitals = 'sessions';
  await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(parsed)), capture));
});

test('derives the distinct Kotlin Markdown, Bases, JSON and CSV presentations from changed facts', async () => {
  const altered = Buffer.from('{"date":"2026-11-01","body":{"weight":1.25,"bodyFatPercentage":0.2},' +
    '"activity":{"walkingRunningDistance":850.5,"cyclingDistance":1125.0,"stepSamples":[{"time":"2026-11-01T06:00","value":123.9,"exactTime":{"epochSecond":1793527200,"nano":1000000,"offset":"-04:00"}}]},' +
    '"nutrition":{"meals":[{"startTime":"2026-11-01T12:00","endTime":"2026-11-01T12:15","name":"Tea, \\"mint\\""}],"vitaminB6":1.125}}');
  const result = await renderAndroidV7FourFormatPreview(settings, altered);
  const text = Object.fromEntries(Object.entries(result).map(([name, bytes]) => [name, Buffer.from(bytes).toString()]));
  assert.match(text.markdown, /Walking\/Running Distance:\*\* 850 m\n/u);
  assert.match(text.markdown, /\| 06:00 \| 123 \|\n/u);
  assert.match(text.bases, /healthmd_schema_profile: android-analytical-v5\n/u);
  assert.match(text.bases, /walking_running_km: 0\.85\n/u);
  assert.match(text.bases, /weight_kg: 1\.3\n/u);
  assert.equal(JSON.parse(text.json).vitamins.vitamin_b6_mg, 1.12);
  assert.match(text.csv, /Activity,Steps Sample,123,count,2026-11-01T06:00:00\.001-04:00\n/u);
  assert.match(text.csv, /Cycling,Cycling Distance,1\.13,km,\n/u);
  assert.match(text.csv, /Body,Body Fat Percentage,20\.0,percent,\n/u);
  assert.match(text.csv, /Nutrition,Meal Name,"Tea, ""mint""",,2026-11-01T12:00:00\n/u);
  assert.match(text.csv, /Vitamins,Vitamin B6,1\.13,mg,\n/u);
});

test('rejects changed saved formats, unowned categories and non-integer counts', async () => {
  const rejected = { message: 'unsupported_body_preview' };
  const invalidMask = Buffer.from(fixture.settings.utf8.replace('"CSV"', '"UNKNOWN"'));
  await assert.rejects(renderAndroidV7FourFormatPreview(invalidMask, capture), rejected);
  const invalidMetadata = Buffer.from(fixture.settings.utf8.replace('"includeMetadata":false', '"includeMetadata":"true"'));
  await assert.rejects(renderAndroidV7FourFormatPreview(invalidMetadata, capture), rejected);
  const wrongFacts = Buffer.from(fixture.capture.utf8.replace('"body":', '"unknown":{},"body":'));
  await assert.rejects(renderAndroidV7FourFormatPreview(settings, wrongFacts), rejected);
  const wrongNumber = Buffer.from(fixture.capture.utf8.replace('"steps":12345', '"steps":12345.0'));
  await assert.rejects(renderAndroidV7FourFormatPreview(settings, wrongNumber), rejected);
});

test('matches the sealed native Sleep and Mobility detail in all four files', async () => {
  const raw = await readFile(new URL('./fixtures/android-v7-sleep-mobility-native-preview-v1.json', import.meta.url));
  assert.equal(hash(raw), '3ab3dc207efc1b753cb9c3ffd7f66718766fdf8a2c827d350f6a3e3996ccae22');
  const detailed = JSON.parse(raw);
  for (const item of [detailed.capture, detailed.settings, ...Object.values(detailed.previews)]) {
    assert.equal(Buffer.byteLength(item.utf8), item.bytes);
    assert.equal(hash(item.utf8), item.sha256);
  }
  const capture = Buffer.from(detailed.capture.utf8);
  const rendered = await renderAndroidV7FourFormatPreview(Buffer.from(detailed.settings.utf8), capture);
  assert.deepEqual(Object.keys(rendered), ['markdown', 'bases', 'json', 'csv']);
  for (const [format, bytes] of Object.entries(rendered)) {
    assert.deepEqual(Buffer.from(bytes).toString(), detailed.previews[format].utf8, format);
  }

  const saved = JSON.parse(detailed.settings.utf8);
  saved.detailOverrides.mobility = 'sessions';
  await assert.rejects(renderAndroidV7FourFormatPreview(Buffer.from(JSON.stringify(saved)), capture));
});
