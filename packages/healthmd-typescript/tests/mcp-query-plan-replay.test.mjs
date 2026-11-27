import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { replayQueryPlan } from '../dist/desktop/internal/query-plan-replay.mjs';

const bytes = readFileSync(new URL('./fixtures/private-ios-v3-metric-series-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  'edef35052b4d9e7126eb94aa9f03051d66a24a670096b24584f5024dfe94b7a7');
const oracle = JSON.parse(bytes).cases[0];
const frame = {
  version: 1, role: 'mcp_query_plan_replay', operation: 'healthmd_metric_chart',
  arguments: Buffer.from(oracle.arguments_utf8).toString('base64'),
};

test('the private plan role matches native invocation settings and exact query bytes', async () => {
  const { plan } = await replayQueryPlan(frame);
  assert.equal(Buffer.from(plan, 'base64').toString(),
    '{"allPages":false,"detailLevel":"summary","query":' + oracle.query_json_utf8 + '}');
});

test('the protected offline entry returns a plan only for an admitted exchange', () => {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const entry = dist + 'desktop/internal/private-export-result-runner.mjs';
  const run = frames => spawnSync(process.execPath, ['--permission', '--allow-fs-read=' + dist + '*', entry], {
    input: [{ probe: 1 }, ...frames].map(value => JSON.stringify(value) + '\n').join(''),
    encoding: 'utf8', timeout: 10_000,
  });
  const close = { close: true };
  const result = run([frame, close]);
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const [probe, reply, extra] = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(probe.version, 1);
  assert.equal(extra, undefined);
  assert.equal(Buffer.from(reply.plan, 'base64').toString(),
    '{"allPages":false,"detailLevel":"summary","query":' + oracle.query_json_utf8 + '}');
  for (const frames of [[{ ...frame, arguments: '***' }, close], [frame], [frame, close, frame]]) {
    const refused = run(frames);
    assert.ifError(refused.error);
    assert.equal(refused.status, 1);
  }
});

test('the plan role rejects crossed operations, extra fields, and invalid arguments', async () => {
  for (const overrides of [
    { role: 'mcp_query_result_replay' }, { operation: 'healthmd_export_raw' }, { operation: 'healthmd_data_records' },
    { arguments: '***' }, { arguments: 'e30=' }, { extra: true },
  ]) {
    await assert.rejects(replayQueryPlan({ ...frame, ...overrides }));
  }
});
