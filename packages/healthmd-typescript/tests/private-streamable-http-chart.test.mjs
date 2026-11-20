import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createPrivateHttpChartSession, createPrivateHttpMetadataSession,
} from '../dist/desktop/private-streamable-http-metadata.js';

const native = JSON.parse(readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.json', import.meta.url)));
const series = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url))).cases[0];
const png = readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.png', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const [initial, initialized, denied, chart] = native.observations[0].frames.map(row => row.request);

function setup(sessionId, modify = result => result) {
  const calls = { clock: 0, uuid: 0, backend: 0 };
  const authority = Object.freeze({
    nowMonotonicMilliseconds() { return ++calls.clock; },
    allocateSessionId() { calls.uuid += 1; return sessionId; },
  });
  const port = Object.freeze({
    queryAndRenderValidatedChart(queryJsonUtf8) {
      calls.backend += 1;
      assert.equal(sha(queryJsonUtf8), series.query_sha256);
      return modify({
        schema: 'healthmd.native_validated_metric_chart_png',
        schemaVersion: 1,
        queryJsonUtf8,
        responseJsonUtf8: new Uint8Array(Buffer.from(series.response_json_utf8)),
        pngBytes: new Uint8Array(png),
      });
    },
  });
  return { session: createPrivateHttpChartSession(authority, port), authority, calls };
}

test('independently renders exact native JSON, PNG and disclosure in the two observed tool responses', async () => {
  for (const { frames, nativePort } of native.observations) {
    assert.equal(png.length, nativePort.pngBytes);
    assert.equal(sha(png), nativePort.pngSha256);
    const { session, calls } = setup(frames[1].request.sessionId);
    for (const [index, { request, expected }] of frames.entries()) {
      const result = await session(request);
      assert.equal(result.status, expected.status);
      assert.deepEqual(result.headers, expected.headers);
      assert.equal(Buffer.byteLength(result.body), expected.bodyBytes);
      assert.equal(sha(result.body), expected.bodySha256);
      assert.equal(calls.backend, index === 3 ? 1 : 0);
      if (index === 3) {
        const parsed = JSON.parse(result.body);
        assert.equal(parsed.result.isError, false);
        assert.equal(parsed.result.structuredContent, undefined);
        assert.deepEqual(parsed.result.content.map(item => item.type), ['text','image','text']);
        assert.equal(parsed.result.content[0].text, series.response_json_utf8);
        assert.equal(parsed.result.content[1].mimeType, 'image/png');
        assert.deepEqual(Buffer.from(parsed.result.content[1].data, 'base64'), png);
      }
    }
    assert.deepEqual(calls, { clock: 3, uuid: 1, backend: 1 });
    assert.equal(session(frames[3].request), undefined);
    assert.equal(calls.backend, 1);
  }
});

test('closed session and Origin gate precede chart selection', async () => {
  const { session, authority, calls } = setup(initialized.sessionId);
  assert.equal(session(denied).status, 403);
  assert.deepEqual(calls, { clock: 0, uuid: 0, backend: 0 });
  assert.equal(session(initial).status, 200);
  assert.equal(session(chart), undefined);
  assert.equal(session(initialized).status, 202);
  assert.equal(session({ ...chart, protocolVersion: '2025-06-18' }), undefined);
  assert.equal(session({ ...chart, sessionId: native.observations[1].frames[1].request.sessionId }).status, 404);
  assert.equal(session({ ...chart, body: chart.body.replace('"steps"', '"heart_rate"') }), undefined);
  assert.equal(session(denied).status, 403);
  assert.equal(calls.backend, 0);
  const earlier = createPrivateHttpMetadataSession(authority);
  earlier(initial);
  earlier(initialized);
  assert.equal(earlier(chart), undefined);
  const accepted = session(chart);
  assert.equal(session(chart), undefined);
  assert.equal((await accepted).status, 200);
  assert.equal(calls.backend, 1);
});

test('invalid ownership, reply scope, canonical page, PNG envelope and asynchronous backend fail closed', async () => {
  let thenReads = 0;
  const { authority } = setup(initialized.sessionId);
  assert.throws(() => createPrivateHttpChartSession(authority, { queryAndRenderValidatedChart() {} }));
  const controls = [
    result => ({ ...result, queryJsonUtf8: new Uint8Array([0]) }),
    result => ({ ...result, responseJsonUtf8: new Uint8Array(Buffer.from(series.response_json_utf8 + '\n')) }),
    result => ({ ...result, responseJsonUtf8: new Uint8Array(Buffer.from(series.response_json_utf8.replace('"count"', '"quantity"'))) }),
    result => ({ ...result, pngBytes: new Uint8Array(65_537) }),
    result => { result.pngBytes[19] = 0; return result; },
    result => ({ ...result, pngBytes: new Uint8Array(new SharedArrayBuffer(png.length)) }),
    () => ({ get then() { thenReads += 1; return () => {}; } }),
    () => Promise.reject(new Error('synthetic rejected chart authority')),
  ];
  for (const invalid of controls) {
    const { session, calls } = setup(initialized.sessionId, invalid);
    session(initial);
    session(initialized);
    assert.equal(await session(chart), undefined);
    assert.equal(session(chart), undefined);
    assert.equal(calls.backend, 1);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(thenReads, 0);
});
