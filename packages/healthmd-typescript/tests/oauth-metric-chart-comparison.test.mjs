import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { losslessJson } from '../dist/encoding/json.js';
import { encodeStreamableHttpValue } from '../dist/desktop/internal/agent-data-http-listener.mjs';
import { openNativeOAuthReadBridge, oauthReadFrameLimit } from '../dist/desktop/internal/oauth-native-read-bridge.mjs';
import { readPrivateJsonFrames } from '../dist/desktop/internal/private-json-frames.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url)));
const image = readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.png', import.meta.url));
const page = fixture.cases[0].response_json_utf8;
const omitted = JSON.stringify({ schema: 'healthmd.query_response', schema_version: 1, items: [] });
const legacyDisclosure = 'History: legacy/unassessed. Completed capture and empty results do not prove full history.';
const browser = { subject: 'synthetic', scopes: ['healthmd:read'] };
const cancel = { requested: false, whenRequested: new Promise(() => {}) };
const chart = { tool: 'healthmd_metric_chart', args: { kind: 'object', entries: [] },
  sessionId: 'test', caller: browser, apps: false, cancel };
const block = (text, png, disclosure = legacyDisclosure) => ({
  content: [{ type: 'text', text }, ...(png === undefined ? [] :
    [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }]),
  { type: 'text', text: disclosure }],
  isError: false,
});

function fixturePipe(t, compareQueries = false) {
  const input = new PassThrough();
  t.after(() => input.end());
  const output = [];
  const written = new EventEmitter();
  async function waitFor(kind, count) {
    while (output.filter(frame => frame.kind === kind).length < count) {
      await once(written, 'frame', { signal: t.signal });
    }
  }
  const bridge = openNativeOAuthReadBridge(readPrivateJsonFrames(input, oauthReadFrameLimit),
    line => {
      output.push(JSON.parse(line));
      written.emit('frame');
    }, { compareQueries });
  return {
    bridge, output, waitFor,
    async reply(id, request, result, compare) {
      const ready = bridge.readOnly(request);
      await waitFor('call', id);
      const exact = Buffer.from(JSON.stringify(result));
      input.write(JSON.stringify({ id, kind: 'result', bytes: exact.toString('base64'),
        ...(compare === 'query' ? { compareQueryResult: true } : compare ? { compareMetricChart: true } : {}) }) + '\n');
      const value = await ready;
      if (value.kind === 'result') {
        const original = await losslessJson.parse(exact, { maximumBytes: 2 * 1024 * 1024, yieldToHost: tick });
        assert.deepEqual(await encodeStreamableHttpValue(value.value), await encodeStreamableHttpValue(original.value));
      }
      return value;
    },
  };
}

test('comparison statuses are bound to the authorized native reply and leave that reply exact', { timeout: 30_000 }, async t => {
  const { reply, output, waitFor } = fixturePipe(t);
  const changed = Buffer.from(image);
  changed[changed.length - 8] ^= 1;
  const canonicalEmpty = '{"items":[],"schema":"healthmd.query_response","schema_version":1}';
  for (const [index, response] of [block(page, image), block(page, changed), block(canonicalEmpty),
    block(page), block('malformed', image), block(page, image, 'wrong disclosure'), block(omitted)].entries()) {
    assert.equal((await reply(index + 1, chart, response, true)).kind, 'result');
  }
  assert.equal((await reply(8, { ...chart, apps: true }, block(page), false)).kind, 'result');
  assert.equal((await reply(9, chart, block(page, image), false)).kind, 'result');
  await waitFor('metric_chart_comparison', 7);
  assert.deepEqual(output.filter(frame => frame.kind === 'metric_chart_comparison').sort((a, b) => a.id - b.id),
    ['match', 'mismatch', 'match', 'mismatch', 'unavailable', 'mismatch', 'mismatch'].map((outcome, index) =>
      ({ id: index + 1, outcome, kind: 'metric_chart_comparison' })));
});

test('an attached comparison on a foreign tool or Apps request crosses no result authority', { timeout: 5000 }, async t => {
  for (const request of [{ ...chart, apps: true }, { ...chart, tool: 'healthmd_status' }]) {
    const { bridge, reply, output } = fixturePipe(t);
    assert.equal((await reply(1, request, block(page), true)).kind, 'unavailable');
    assert.equal(await bridge.done, false);
    assert.equal(output.length, 1);
  }
});

test('typed OAuth comparison returns the original native wire and only reports a bounded outcome', { timeout: 30_000 }, async t => {
  const { reply, output, waitFor } = fixturePipe(t, true);
  const appsChart = { ...chart, apps: true };
  const receipt = JSON.parse(page);
  const error = { content: [{ type: 'text', text: '{"code":"synthetic_refusal"}' }], isError: true };
  const request = { ...chart, tool: 'healthmd_workouts' };
  for (const [index, [call, result]] of [
    [chart, block(page, image)],
    [appsChart, { ...block(page), structuredContent: receipt }],
    [appsChart, block(page)],
    [request, error],
    [request, { content: [{ type: 'text', text: 'malformed' }], isError: false }],
  ].entries()) {
    assert.equal((await reply(index + 1, call, result, 'query')).kind, 'result');
  }
  await waitFor('query_result_comparison', 5);
  assert.deepEqual(output.filter(frame => frame.kind === 'query_result_comparison').sort((a, b) => a.id - b.id),
    ['match', 'match', 'mismatch', 'match', 'unavailable'].map((outcome, index) =>
      ({ id: index + 1, outcome, kind: 'query_result_comparison' })));
});

test('a typed comparison marker on readiness or Agent Data closes the private pipe', { timeout: 5000 }, async t => {
  for (const tool of ['healthmd_status', 'healthmd_data_records']) {
    const { bridge, reply, output } = fixturePipe(t, true);
    assert.equal((await reply(1, { ...chart, tool }, block(page), 'query')).kind, 'unavailable');
    assert.equal(await bridge.done, false);
    assert.equal(output.length, 1);
  }
});

test('a typed comparison requires opt-in from the launch handshake', { timeout: 5000 }, async t => {
  const { bridge, reply, output } = fixturePipe(t);
  assert.equal((await reply(1, chart, block(page, image), 'query')).kind, 'unavailable');
  assert.equal(await bridge.done, false);
  assert.equal(output.length, 1);
});
