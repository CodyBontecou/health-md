import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { losslessJson } from '../dist/encoding/json.js';
import { canonical } from '../dist/desktop/internal/native-query.js';
import { presentQueryToolResult } from '../dist/desktop/internal/query-tool-result.js';
import { compareNativeQueryResult, replayQueryResult } from '../dist/desktop/internal/query-result-replay.mjs';

const fixture = readFileSync(new URL('./fixtures/mcp-query-result-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  '36b2a0953d9d0be5743b63f490b3bf772b6f8a1bc05df67071b94ebe6956e692');
const { cases } = JSON.parse(fixture);
assert.equal(cases.length, 20);

const independentFrame = { role: 'mcp_query_result_replay', version: 2, operation: 'healthmd_query', apps: false };
const requiresLegacy = { requiresLegacyQueryVerdict: true };
const jsonOptions = { maximumBytes: 4096, yieldToHost: async () => {} };

for (const fixture of cases) {
  test('native MCP query presentation matches ' + fixture.name, async () => {
    const parsed = await losslessJson.parse(Buffer.from(fixture.input_json_utf8), {
      maximumBytes: 4096, yieldToHost: async () => {},
    });
    assert.equal(parsed.ok, true);
    const result = await presentQueryToolResult(parsed.value, { isError: fixture.is_error, apps: fixture.apps });
    assert.equal(Buffer.from(await canonical(result)).toString('utf8'), fixture.result_json_utf8);
    assert.deepEqual(await replayQueryResult({
      role: 'mcp_query_result_replay', version: 1, operation: 'healthmd_query',
      apps: fixture.apps, isError: fixture.is_error, receipt: Buffer.from(fixture.input_json_utf8).toString('base64'),
    }), {
      resultBytes: Buffer.byteLength(fixture.result_json_utf8),
      resultSha256: createHash('sha256').update(fixture.result_json_utf8).digest('hex'),
    });
  });
}

test('query replay refuses other roles, foreign operations, and malformed receipts', async () => {
  const frame = { role: 'mcp_query_result_replay', version: 1, operation: 'healthmd_query',
    apps: false, isError: false, receipt: Buffer.from('{}').toString('base64') };
  for (const fields of [{ role: 'mcp_export_result_replay' }, { operation: 'healthmd_data_records' },
    { operation: 'healthmd_status' }, { receipt: '!!!!' }, { receipt: 'ew==' }, { extra: true }]) {
    await assert.rejects(replayQueryResult({ ...frame, ...fields }));
  }
});

test('query replay builds the exact native chart image block', async () => {
  const pageFixture = readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url));
  assert.equal(createHash('sha256').update(pageFixture).digest('hex'),
    'edef35052b4d9e7126eb94aa9f03051d66a24a670096b24584f5024dfe94b7a7');
  const page = JSON.parse(pageFixture).cases[0].response_json_utf8;
  const png = readFileSync(new URL('./fixtures/private-streamable-http-chart-native-v1.png', import.meta.url));
  const native = JSON.stringify({ content: [
    { text: page, type: 'text' },
    { data: png.toString('base64'), mimeType: 'image/png', type: 'image' },
    { text: 'History: legacy/unassessed. Completed capture and empty results do not prove full history.', type: 'text' },
  ], isError: false });
  assert.deepEqual(await replayQueryResult({
    ...independentFrame, operation: 'healthmd_metric_chart', receipt: Buffer.from(page).toString('base64'),
  }), { resultBytes: Buffer.byteLength(native), resultSha256: createHash('sha256').update(native).digest('hex') });
});

test('independent query replay classifies known native receipts and asks for the verdict on opaque values', async () => {
  const cancellation = {
    error: 'healthmd_request_cancelled', status: 'cancelled', operation_outcome: 'cancelled',
    message: 'The transient health query waiter was cancelled.',
  };
  const backend = { error: 'synthetic_unavailable', message: 'Synthetic source unavailable' };
  const success = { schema: 'healthmd.query_response', schema_version: 1 };
  for (const [value, isError] of [
    [success, false], [{ ...success, schema: 'healthmd.mcp_query_pages', pages: [] }, false],
    [backend, true], [cancellation, true],
    [{ ...backend, job_id: '00000000-0000-4000-8000-000000000001', wake_window_seconds: 10 }, true],
    [{ ...backend, error: cancellation.error }], [{ ...cancellation, status: 'accepted' }],
    [{ ...backend, wake_window_seconds: -1 }], [{ ...backend, job_id: 'invalid' }],
    [{ ...backend, extra: true }], [{ ...success, error: 'opaque' }], [{ synthetic: 'opaque' }], [null],
  ]) {
    const frame = { ...independentFrame, receipt: Buffer.from(JSON.stringify(value)).toString('base64') };
    assert.deepEqual(await replayQueryResult(frame), isError === undefined ? requiresLegacy :
      await replayQueryResult({ ...frame, version: 1, isError }));
    await assert.rejects(replayQueryResult({ ...frame, isError: false }));
  }
});

test('OAuth query observation independently detects a conflicting native verdict', async () => {
  for (const [receipt, isError, expected] of [
    [{ schema: 'healthmd.query_response', schema_version: 1 }, true, 'mismatch'],
    [{ error: 'synthetic_unavailable', message: 'Synthetic source unavailable' }, false, 'mismatch'],
    [{ synthetic: 'opaque' }, false, 'match'],
  ]) {
    const parsed = await losslessJson.parse(Buffer.from(JSON.stringify(receipt)), jsonOptions);
    assert.equal(parsed.ok, true);
    const native = await presentQueryToolResult(parsed.value, { isError, apps: true });
    assert.equal(await compareNativeQueryResult('healthmd_query', true, native, { requested: false }), expected);
    assert.equal(await compareNativeQueryResult('healthmd_query', true, native, { requested: true }), 'unavailable');
  }
});
