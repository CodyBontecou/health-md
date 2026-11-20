import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderPrivateOnePointStepsRgba } from '../dist/desktop/private-one-point-steps-raster.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url)));
const page = fixture.cases[0].response_json_utf8;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const render = value => renderPrivateOnePointStepsRgba(Buffer.from(value));

test('one-point steps draw rules match the raw RGBA decoded from the retained chart', async () => {
  assert.equal(sha(page), '77e005fc07e7d6889613c1ba04e4b1a3af6e13612fad59eef3a16ab06ba3612d');
  const pixels = await render(page);
  assert.equal(pixels.byteLength, 1200 * 675 * 4);
  assert.equal(sha(pixels), 'eade4cd9671f227950e2417a2042aa8d213ff5419e7f84f7ce6f06e9e9fd3f9b');

  const changed = page.replace('"value":12345', '"value":23456');
  assert.notEqual(changed, page);
  const alternative = await render(changed);
  let changedChannels = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] === alternative[i]) continue;
    changedChannels++;
    const pixel = Math.floor(i / 4);
    const x = pixel % 1200;
    const y = Math.floor(pixel / 1200);
    assert(x >= 38 && x < 68 && ((y >= 110 && y < 117) || (y >= 578 && y < 585)));
  }
  assert(changedChannels > 0);
});

test('the private raster refuses incomplete, noncanonical and unsupported source scopes', async () => {
  const mutations = [
    page + '\n',
    page.replace('"value":12345', '"value":9999'),
    page.replace('"value":12345', '"value":100000'),
    page.replace('"value":12345', '"value":12345.5'),
    page.replace('"metric_id":"steps"', '"metric_id":"workout_minutes"'),
    page.replace('"status":"available","value"', '"status":"partial","value"'),
    page.replace('"owner_date":"2026-03-15","status"', '"owner_date":"2026-03-16","status"'),
    page.replace('"metric_id":"steps"', '"metric_id":"steps","metric_id":"steps"'),
  ];
  assert(mutations.every(input => input !== page));
  for (const input of mutations) await assert.rejects(render(input));
  await assert.rejects(renderPrivateOnePointStepsRgba(new Uint8Array(4097)));
});
