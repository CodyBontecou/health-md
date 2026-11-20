import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createPrivateHttpAppsChartSession } from '../dist/desktop/private-streamable-http-metadata.js';

const metric = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url))).cases[0];
const captureRoot = process.env.HEALTHMD_APPS_HTTP_NATIVE_CAPTURE_DIR;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const protocol = '2025-11-25';
const sessions = ['11738f23-c382-4754-bee0-134a913c0441', 'e765e06f-4539-4901-8d69-9e2a134fe645'];
const initBody = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}},"clientInfo":{"name":"healthmd-fixture","version":"1"}}}';
const readyBody = '{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}';
const resourceBody = '{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"ui://healthmd/query-visualization-v1"}}';
const chartBody = '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"healthmd_metric_chart","arguments":{"dates":{"range":{"end_date":"2026-03-16","start_date":"2026-03-15"},"type":"exact"},"metrics":{"metric_ids":["steps"],"type":"explicit"},"page":{"max_bytes":262144,"max_items":250},"sources":{"type":"all_available"}}}}';
const deniedOrigin = 'https://browser.example.invalid';
const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const frames = [
  ['initialize', initBody, null, 200, 768, '684be4ef7f3e1c0c2122f01b5edbb99fb76decb6ade7e00b61934005ae9d9fc4'],
  ['initialized', readyBody, null, 202, 0, empty],
  ['resource', resourceBody, null, 200, 38131, '56b54a47e62a81bc4f35c2b2805b25be10d3bafaff5e98532b71b9c832978ebe'],
  ['origin_denied', chartBody, deniedOrigin, 403, 0, empty],
  ['chart', chartBody, null, 200, 3380, '07e3700d2c41d645c3c5023190f3460b56385634cfcc191d3648320b4ba94f98'],
];

function request(body, sessionId = sessions[0], origin = null) {
  return { method: 'POST', path: '/mcp', host: 'localhost', origin,
    accept: 'application/json, text/event-stream', contentType: 'application/json',
    sessionId, protocolVersion: sessionId === null ? null : protocol, body };
}

function fixture(id = sessions[0], modifyPage = value => value) {
  const calls = { clock: 0, uuid: 0, page: 0 };
  const session = createPrivateHttpAppsChartSession(Object.freeze({
    nowMonotonicMilliseconds() { return ++calls.clock; },
    allocateSessionId() { calls.uuid += 1; return id; },
  }), Object.freeze({
    queryValidatedPage(queryJsonUtf8) {
      calls.page += 1;
      assert.equal(sha(queryJsonUtf8), metric.query_sha256);
      return modifyPage({ schema: 'healthmd.native_validated_query_page', schemaVersion: 1, queryJsonUtf8,
        responseJsonUtf8: new Uint8Array(Buffer.from(metric.response_json_utf8)) });
    },
  }));
  return { session, calls };
}

test('Apps metadata and typed chart reproduce both native sessions with no render capability', async () => {
  for (const [run, id] of sessions.entries()) {
    const { session, calls } = fixture(id);
    for (const [name, body, origin, status, bytes, digest] of frames) {
      const frame = request(body, name === 'initialize' ? null : id, origin);
      const answer = await session(frame);
      assert.equal(answer.status, status);
      const headers = bytes ? [['content-type', 'application/json']] : [];
      headers.push(['cache-control', 'no-store']);
      if (name === 'initialize') headers.push(['mcp-session-id', id]);
      assert.deepEqual(answer.headers, headers);
      assert.equal(Buffer.byteLength(answer.body), bytes);
      assert.equal(sha(answer.body), digest);
      assert.equal(calls.page, name === 'chart' ? 1 : 0);
      if (captureRoot) {
        const directory = join(captureRoot, run === 0 ? 'one' : 'two');
        const responseBody = readFileSync(join(directory, name + '.body'));
        assert.deepEqual(Buffer.from(answer.body), responseBody);
        const requestWire = readFileSync(join(directory, name + '.request.http'));
        assert.deepEqual(Buffer.from(frame.body), requestWire.subarray(requestWire.indexOf('\r\n\r\n') + 4));
      }
    }
    assert.deepEqual(calls, { clock: 4, uuid: 1, page: 1 });
    assert.equal(session(request(chartBody, id)), undefined);
  }
});

test('the private Apps route refuses wrong policy selectors and enforces ready, resource, then one chart', async () => {
  const { session, calls } = fixture();
  const denied = request(chartBody, sessions[0], deniedOrigin);
  const init = request(initBody, null);
  const ready = request(readyBody);
  const resource = request(resourceBody);
  const chart = request(chartBody);
  for (const wrong of [
    { ...init, body: init.body.replace(/"capabilities":\{.*?\},"clientInfo"/u, '"capabilities":{},"clientInfo"') },
    { ...init, path: '/wrong' },
    { ...init, method: 'GET' },
    { ...init, host: '127.0.0.1' },
    { ...init, contentType: 'text/plain' },
    { ...init, origin: 'http://localhost' },
  ]) assert.equal(session(wrong), undefined);
  assert.equal(session(denied).status, 403);
  assert.deepEqual(calls, { clock: 0, uuid: 0, page: 0 });
  assert.equal(session(init).status, 200);
  assert.equal(session(resource), undefined);
  assert.equal(session(chart), undefined);
  assert.equal(session(ready).status, 202);
  assert.equal(session(chart), undefined);
  assert.equal(session({ ...resource, body: resource.body.replace('query-visualization-v1', 'pairing-qr-v1') }), undefined);
  assert.equal(session({ ...ready, body: '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' }), undefined);
  assert.equal(session({ ...resource, sessionId: sessions[1] }).status, 404);
  assert.equal(session({ ...resource, protocolVersion: '2025-06-18' }), undefined);
  assert.equal(session(resource).status, 200);
  assert.equal(session(resource), undefined);
  assert.equal(session(denied).status, 403);
  assert.equal(session({ ...chart, body: chart.body.replace('"steps"', '"weight"') }), undefined);
  assert.equal(calls.page, 0);
  const pending = session(chart);
  assert.equal(session(chart), undefined);
  assert.equal((await pending).status, 200);
  assert.equal(calls.page, 1);
});

test('chart preserves i64 lexemes and a refused native reply consumes its sole admission', async () => {
  const wide = metric.response_json_utf8.replace('"value":12345', '"value":9007199254740993');
  assert.notEqual(wide, metric.response_json_utf8);
  for (const [change, succeeds] of [
    [value => ({ ...value, responseJsonUtf8: new Uint8Array(Buffer.from(wide)) }), true],
    [value => ({ ...value, responseJsonUtf8: new Uint8Array(Buffer.from(metric.response_json_utf8 + '\n')) }), false],
    [value => ({ ...value, queryJsonUtf8: new Uint8Array([1]) }), false],
    [value => ({ ...value, pngBytes: new Uint8Array() }), false],
    [() => Promise.reject(Error('synthetic asynchronous page port')), false],
  ]) {
    const { session, calls } = fixture(sessions[0], change);
    session(request(initBody, null));
    session(request(readyBody));
    session(request(resourceBody));
    const result = await session(request(chartBody));
    if (succeeds) {
      assert.equal(result.status, 200);
      const pageText = JSON.parse(result.body).result.content[0].text;
      assert.equal(pageText, wide);
      assert.ok(result.body.endsWith('"structuredContent":' + wide + '}}'));
    } else {
      assert.equal(result, undefined);
    }
    assert.equal(session(request(chartBody)), undefined);
    assert.equal(calls.page, 1);
  }
  await new Promise(resolve => setImmediate(resolve));
});
