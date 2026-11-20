import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { createPrivateHttpRasterChartSession } from '../dist/desktop/private-streamable-http-metadata.js';

const captured = JSON.parse(readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.json', import.meta.url)));
const metric = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url))).cases[0];
const [initial, ready, denied, chart] = captured.observations[0].frames.map(row => row.request);
const sha = value => createHash('sha256').update(value).digest('hex');

function fixture(id, change = value => value) {
  const calls = { page: 0, clock: 0, uuid: 0, crc: 0 };
  const handle = createPrivateHttpRasterChartSession(Object.freeze({
    nowMonotonicMilliseconds() { return ++calls.clock; },
    allocateSessionId() { calls.uuid += 1; return id; },
  }), Object.freeze({
    queryValidatedPage(queryJsonUtf8) {
      calls.page += 1;
      assert.equal(sha(queryJsonUtf8), metric.query_sha256);
      return change({
        schema: 'healthmd.native_validated_query_page', schemaVersion: 1, queryJsonUtf8,
        responseJsonUtf8: new Uint8Array(Buffer.from(metric.response_json_utf8)),
      });
    },
  }), Object.freeze({
    crc32(value) { calls.crc += 1; return crc32(value); },
  }));
  return { handle, calls };
}

test('admitted private query uses page only and reconstructs both exact native 75910-byte chart bodies', async () => {
  for (const { frames, nativePort } of captured.observations) {
    const { handle, calls } = fixture(frames[1].request.sessionId);
    for (const [index, row] of frames.entries()) {
      const result = await handle(row.request);
      assert.equal(result.status, row.expected.status);
      assert.deepEqual(result.headers, row.expected.headers);
      assert.equal(Buffer.byteLength(result.body), row.expected.bodyBytes);
      assert.equal(sha(result.body), row.expected.bodySha256);
      assert.equal(calls.page, index === 3 ? 1 : 0);
      assert.equal(calls.crc, index === 3 ? 3 : 0);
      if (index === 3) {
        const value = JSON.parse(result.body);
        const [page, image, history] = value.result.content;
        assert.equal(page.text, metric.response_json_utf8);
        assert.equal(image.mimeType, 'image/png');
        assert.equal(sha(Buffer.from(image.data, 'base64')), nativePort.pngSha256);
        assert.equal(history.type, 'text');
        assert.equal(value.result.structuredContent, undefined);
      }
    }
    assert.deepEqual(calls, { page: 1, clock: 3, uuid: 1, crc: 3 });
    assert.equal(handle(frames[3].request), undefined);
    assert.equal(calls.page, 1);
  }
});

test('a pending admitted chart completes once; denied and invalid operations never call page or CRC', async () => {
  const { handle, calls } = fixture(ready.sessionId);
  assert.equal(handle(denied).status, 403);
  assert.deepEqual(calls, { page: 0, clock: 0, uuid: 0, crc: 0 });
  assert.equal(handle(initial).status, 200);
  assert.equal(handle(chart), undefined);
  assert.equal(handle(ready).status, 202);
  assert.equal(handle({ ...chart, protocolVersion: '2025-06-18' }), undefined);
  assert.equal(handle({ ...chart, sessionId: captured.observations[1].frames[1].request.sessionId }).status, 404);
  assert.equal(handle({ ...chart, body: chart.body.replace('"steps"', '"weight"') }), undefined);
  assert.equal(handle(denied).status, 403);
  assert.equal(calls.page, 0);
  assert.equal(calls.crc, 0);
  const active = handle(chart);
  assert.equal(handle(chart), undefined);
  assert.equal((await active).status, 200);
  assert.equal(calls.page, 1);
  assert.equal(calls.crc, 3);
});

test('non-page reply, query substitution and unsupported local raster consume admission without rendering', async () => {
  for (const change of [
    value => ({ ...value, pngBytes: new Uint8Array(0) }),
    value => ({ ...value, queryJsonUtf8: new Uint8Array([1]) }),
    value => ({ ...value, responseJsonUtf8: new Uint8Array(Buffer.from(metric.response_json_utf8 + '\n')) }),
    value => ({ ...value, responseJsonUtf8: new Uint8Array(Buffer.from(metric.response_json_utf8.replace('12345', '9999'))) }),
    () => Promise.reject(Error('synthetic asynchronous page port')),
  ]) {
    const { handle, calls } = fixture(ready.sessionId, change);
    handle(initial);
    handle(ready);
    assert.equal(await handle(chart), undefined);
    assert.equal(handle(chart), undefined);
    assert.equal(calls.page, 1);
    assert.equal(calls.crc, 0);
  }
  await new Promise(resolve => setImmediate(resolve));
});
