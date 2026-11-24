import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { renderMetricChartRgba } from '../dist/desktop/internal/metric-chart-raster.js';
import { encodeMetricChartPng } from '../dist/desktop/private-one-point-steps-png.js';
import { losslessJson } from '../dist/encoding/json.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/metric-chart-render-native-v1.json', import.meta.url)));
const checksum = Object.freeze({ crc32 });
const extent = Object.freeze({ width: 1200, height: 675 });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function denseResponse() {
  const items = [];
  for (let group = 0; group < 6; group++) {
    for (let index = 0; index < 84; index++) {
      const month = String(Math.trunc(index / 28) + 1).padStart(2, '0');
      const day = String(index % 28 + 1).padStart(2, '0');
      items.push({ type: 'metric', metric: {
        metric_id: `test_${group}`, owner_date: `2026-${month}-${day}`, status: 'available',
        value: { type: 'count', value: (index * index * 179 + group * 313 * index + 1901) % 2048 },
      } });
    }
  }
  return JSON.stringify({ items });
}

for (const fixture of fixtures.cases) {
  test(`stock Rust metric chart matches ${fixture.name}`, async () => {
    const text = fixture.response_json_utf8 ?? denseResponse();
    if (fixture.response_sha256) assert.equal(sha(text), fixture.response_sha256);
    const input = await losslessJson.parse(Buffer.from(text), {
      maximumBytes: 2 * 1024 * 1024, yieldToHost: async () => {},
    });
    assert(input.ok);
    const rgba = renderMetricChartRgba(input.value);
    if (fixture.png === null) {
      assert.equal(rgba, undefined);
      return;
    }
    assert.equal(rgba?.length, 3_240_000);
    const png = encodeMetricChartPng(rgba, extent, checksum);
    assert.equal(png.length, fixture.png.bytes);
    assert.equal(sha(png), fixture.png.sha256);
  });
}

test('stored PNG fallback matches Rust on the same incompressible raster', () => {
  const rgba = new Uint8Array(3_240_000);
  let state = 17;
  for (let index = 0; index < rgba.length; index++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    rgba[index] = state >>> 24;
  }
  const png = Buffer.from(encodeMetricChartPng(rgba, extent, checksum));
  assert.equal(png.length, fixtures.stored_raster.bytes);
  assert.equal(sha(png), fixtures.stored_raster.sha256);
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)), { maxOutputLength: 3_240_675 });
  for (let row = 0; row < extent.height; row++) assert.equal(rows[row * 4801], 0);
});
