import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { crc32, inflateSync } from 'node:zlib';
import test from 'node:test';
import { encodePrivateOnePointStepsPng } from '../dist/desktop/private-one-point-steps-png.js';
import { renderPrivateOnePointStepsRgba } from '../dist/desktop/private-one-point-steps-raster.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url)));
const native = readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.png', import.meta.url));
const extent = { width: 1200, height: 675 };
const sha = value => createHash('sha256').update(value).digest('hex');
const checksum = Object.freeze({ crc32 });
const raster = () => renderPrivateOnePointStepsRgba(new Uint8Array(Buffer.from(fixture.cases[0].response_json_utf8)));

function parsePng(input) {
  const bytes = Buffer.from(input);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const chunks = [];
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const last = offset + 12 + length;
    assert(last <= bytes.length);
    const type = bytes.subarray(offset + 4, offset + 8).toString('ascii');
    assert.equal(crc32(bytes.subarray(offset + 4, last - 4)), bytes.readUInt32BE(last - 4));
    chunks.push({ type, data: bytes.subarray(offset + 8, last - 4) });
    offset = last;
  }
  return chunks;
}

test('generated raster encodes whole PNG and each IDAT byte exactly like both native captures', async () => {
  const rgba = await raster();
  assert.equal(sha(rgba), 'eade4cd9671f227950e2417a2042aa8d213ff5419e7f84f7ce6f06e9e9fd3f9b');
  const complete = Buffer.from(encodePrivateOnePointStepsPng(rgba, extent, checksum));
  assert.equal(sha(native), '3aec626c30df2941d390335b4af4391e17eb923ebe7769bd2c98227e7b752a99');
  assert.deepEqual(complete, native);
  const parts = parsePng(complete);
  assert.deepEqual(parts.map(({ type, data }) => [type, data.length]), [['IHDR', 13], ['IDAT', 55433], ['IEND', 0]]);
  const idat = parts[1].data;
  assert.equal(sha(idat), '045d90f64d4603b70476727d1e2d47db94dbc0eab6fc174bdbcfa615d50f3752');
  assert.deepEqual(idat, parsePng(native)[1].data);

  const rows = inflateSync(idat, { maxOutputLength: 3_240_675 });
  assert.equal(rows.length, 3_240_675);
  assert.deepEqual(rows, inflateSync(parsePng(native)[1].data, { maxOutputLength: 3_240_675 }));
  // Independent reciprocal filter. The encoder never receives the native PNG or filtered stream.
  const decoded = new Uint8Array(rgba.length);
  for (let row = 0; row < extent.height; row++) {
    const from = row * 4801;
    const to = row * 4800;
    assert.equal(rows[from], 1);
    for (let at = 0; at < 4800; at++) {
      decoded[to + at] = rows[from + at + 1] + (at < 4 ? 0 : decoded[to + at - 4]);
    }
  }
  assert.deepEqual(decoded, rgba);
});

test('unsupported extent, unowned input and out-of-scope compression abort before publishing', async () => {
  let checksumCalls = 0;
  const port = Object.freeze({ crc32(input) { checksumCalls += 1; return crc32(input); } });
  assert.throws(() => encodePrivateOnePointStepsPng(new Uint8Array(0), { width: 675, height: 1200 }, port), /extent/);
  assert.throws(() => encodePrivateOnePointStepsPng(new Uint8Array(0), extent, port), /raster size/);
  const shared = new Uint8Array(new SharedArrayBuffer(3_240_000));
  assert.throws(() => encodePrivateOnePointStepsPng(shared, extent, port));
  const noisy = new Uint8Array(3_240_000);
  for (let i = 0; i < noisy.length; i++) noisy[i] = i;
  assert.throws(() => encodePrivateOnePointStepsPng(noisy, extent, port), /output exceeds/);
  assert.equal(checksumCalls, 0);

  const rgba = await raster();
  assert.throws(() => encodePrivateOnePointStepsPng(rgba, extent, Object.freeze({ crc32: () => -1 })), /checksum/);
});

test('the encoder recomputes bytes for a changed admitted raster', async () => {
  const rgba = await raster();
  rgba[0] ^= 1;
  const alternative = encodePrivateOnePointStepsPng(rgba, extent, checksum);
  assert.notEqual(sha(alternative), sha(native));
  const rows = inflateSync(parsePng(alternative)[1].data, { maxOutputLength: 3_240_675 });
  assert.equal(rows[1], rgba[0]);
});
