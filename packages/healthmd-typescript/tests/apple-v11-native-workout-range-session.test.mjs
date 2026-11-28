import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openAppleV11SleepRangeSession } from '../dist/operations/internal/apple-v11-sleep-range-session.js';
import { runLockedRustOracle } from './helpers/locked-rust-oracle.mjs';

const fixture = readFileSync(new URL(
  '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-workout-native-session-registry3-oracle-v1.json',
  import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(fixture), '3440e79462abe8c41d4ccee014641736d435cb47946f8c61590348e0d04970ce');

test('the native-shaped workout session matches all frozen Rust envelopes', async () => {
  const { cases } = JSON.parse(fixture);
  assert.deepEqual(cases.map(({ steps }) => steps.length - 1), [31, 3, 3]);
  for (const { steps, results } of cases) {
    const session = await openAppleV11SleepRangeSession(Buffer.from(steps[0].json));
    for (const [index, step] of steps.slice(1).entries()) {
      const response = await session.accept(Buffer.from(step.json), { isCancelled: () => step.cancelled === true });
      assert.equal(response.length, results[index + 1].byte_count);
      assert.equal(sha(response), results[index + 1].sha256);
    }
    session.dispose();
  }
});

test('workout count overflow leaves the final batch retryable with the Rust result', {
  skip: process.env.HEALTHMD_ENCODING_FROZEN_ONLY === '1' && 'Live Rust oracle runs in the full local gate',
}, async () => {
  const { steps: source } = JSON.parse(fixture).cases[0];
  const config = JSON.parse(source[0].json);
  config.selected_selection_ids = ['workouts'];
  function countBatch(index, decimal) {
    const batch = JSON.parse(source[index + 1].json);
    const count = batch.records.find(record => record.output_key === 'workout_count');
    count.source_ordinal = String(index + 1);
    count.value.number.decimal = decimal;
    return { op: 'semantic_batch', json: JSON.stringify({ ...batch, records: [count], final_batch: index === 1 }) };
  }
  const steps = [
    { op: 'semantic_open', json: JSON.stringify(config) },
    countBatch(0, '170141183460469231731687303715884105727'),
    countBatch(1, '1'),
    countBatch(1, '0'),
  ];
  const binary = fileURLToPath(new URL(
    '../../healthmd-core-rust/target/debug/examples/migration_daily_shadow_oracle', import.meta.url));
  const rust = runLockedRustOracle(binary, { steps }, 2 * 1024 * 1024);
  assert.ifError(rust.error);
  assert.equal(rust.status, 0, rust.stderr);
  const { results } = JSON.parse(rust.stdout);
  assert.deepEqual(results.map(result => result.ok), [true, true, false, true]);
  const owner = await openAppleV11SleepRangeSession(Buffer.from(steps[0].json));
  const accept = step => owner.accept(Buffer.from(step.json), { isCancelled: () => false });
  assert.deepEqual(Buffer.from(await accept(steps[1])), Buffer.from(results[1].bytes_base64, 'base64'));
  await assert.rejects(accept(steps[2]), /unsupported_semantic_scope/u);
  assert.deepEqual(Buffer.from(await accept(steps[3])), Buffer.from(results[3].bytes_base64, 'base64'));
});
