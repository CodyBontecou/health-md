import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { AppleV7HistoricalJsonPlanFailure } from '../dist/operations/apple-v7-historical-json-plan.js';
import { planAppleV7WeeklySteps } from '../dist/operations/apple-v7-weekly-steps-plan.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/apple-v7-weekly-steps-native-v1.json', import.meta.url), 'utf8'));
const names = ['configuration', 'batch', 'semanticResult'];
const input = names.map(name => Buffer.from(fixture.frames[name].base64, 'base64'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeSha = async chunks => digest(Buffer.concat(chunks));

function failure(code) {
  return error => {
    assert.ok(error instanceof AppleV7HistoricalJsonPlanFailure);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    return true;
  };
}

function mutate(frame, change) {
  const decoded = JSON.parse(input[frame]);
  change(decoded);
  const frames = [...input];
  frames[frame] = Buffer.from(JSON.stringify(decoded));
  return frames;
}

test('the private renderer matches both retained native weekly overwrite artifacts in exact order', async () => {
  for (const [index, name] of names.entries()) {
    assert.equal(digest(input[index]), fixture.frames[name].sha256);
    assert.equal(input[index].length, fixture.frames[name].bytes);
  }
  const nativeBytes = fixture.nativeBodies.map(encoded => Buffer.from(encoded, 'base64'));
  assert.deepEqual(nativeBytes.map(bytes => bytes.length), [2_275, 1_529]);

  const observed = [];
  const result = await planAppleV7WeeklySteps(...input, async chunks => {
    observed.push(Buffer.concat(chunks));
    return nativeSha(chunks);
  });
  assert.deepEqual(result.plan, fixture.expectedPlan);
  assert.deepEqual(result.artifactBytes.map(bytes => Buffer.from(bytes)), nativeBytes);
  assert.equal(observed.length, 4);

  for (const [index, artifact] of result.plan.items.entries()) {
    const preimage = [Buffer.from('healthmd.artifact_id.v1\0')];
    for (const text of [result.plan.request_id, result.plan.session_id, result.plan.profile, artifact.relative_path,
                        artifact.media_type, artifact.write_mode, artifact.sha256]) {
      const bytes = Buffer.from(text);
      const length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      preimage.push(length, bytes);
    }
    assert.deepEqual(observed[index * 2], nativeBytes[index]);
    assert.deepEqual(observed[index * 2 + 1], Buffer.concat(preimage));
    assert.equal(digest(observed[index * 2 + 1]), artifact.artifact_id);
  }
});

test('rejected scope, typed numbers, malformed frames and excessive inputs never acquire SHA', async () => {
  let calls = 0;
  const instrumented = async chunks => { calls++; return nativeSha(chunks); };
  const weeklyValue = value => value.rollups[0].values[0];
  const refused = [
    mutate(0, value => { value.write_mode = 'update'; }),
    mutate(0, value => { value.calendar_time_zone = 'Asia/Kathmandu'; }),
    mutate(0, value => { value.profile = 'apple_health_data_v8'; }),
    mutate(0, value => { value.request_id = 'another-job'; }),
    mutate(0, value => { value.rollups.generated_at = '2026-11-20T10:43:10Z'; }),
    mutate(0, value => { value.rollups.metrics.steps.statistic_order.reverse(); }),
    mutate(0, value => { value.paths.base_directory = '..'; }),
    mutate(0, value => { value.pin = { engine: 'rust' }; }),
    mutate(1, value => { value.days[0].metrics[0].public_value = 4322; }),
    mutate(1, value => { value.days[0].owner_date = '2026-03-03'; }),
    mutate(1, value => { value.days[0].daily_note = { content: 'synthetic' }; }),
    mutate(2, value => { value.session_id = 'different-session'; }),
    mutate(2, value => { value.rollups[0].period = 'range'; }),
    mutate(2, value => { value.rollups[0].source_dates.push('2026-03-03'); }),
    mutate(2, value => { weeklyValue(value).primary_value.number.decimal = '18446744073709551616'; }),
    mutate(2, value => { weeklyValue(value).primary_value.number.decimal = '04321'; }),
    mutate(2, value => { weeklyValue(value).primary_value.unit.id = 'steps'; }),
    mutate(2, value => { weeklyValue(value).primary_value.number.representation = 'signed_integer'; }),
    mutate(2, value => { weeklyValue(value).statistics.average_of_daily_values.number.bits = '7ff8000000000000'; }),
    mutate(2, value => { weeklyValue(value).statistics.average_of_daily_values.number.bits = '40b0e10000000001'; }),
    mutate(2, value => { weeklyValue(value).statistics.minimum_daily_value.number.decimal = '4320'; }),
    mutate(2, value => { delete weeklyValue(value).statistics.days_counted; }),
    [Buffer.from(input[0].toString().replace('"api":null', '"api":null,"api":null')), input[1], input[2]],
    [input[0], input[1], Buffer.from([0xff])],
    [input[0], input[1], new DataView(new ArrayBuffer(2))],
  ];
  for (const frames of refused) {
    await assert.rejects(planAppleV7WeeklySteps(...frames, instrumented), failure('invalid_request'));
  }
  for (let index = 0; index < input.length; index++) {
    const frames = [...input];
    frames[index] = Buffer.alloc(2_049);
    await assert.rejects(planAppleV7WeeklySteps(...frames, instrumented), failure('request_too_large'));
  }
  assert.equal(calls, 0);
});

test('a missing, malformed or failed SHA capability never returns a partial plan', async () => {
  for (const bad of [undefined, async () => 'A'.repeat(64), async () => '0'.repeat(63),
                     async () => { throw new Error('host SHA failed'); }]) {
    await assert.rejects(planAppleV7WeeklySteps(...input, bad), failure('hash_unavailable'));
  }
  let calls = 0;
  await assert.rejects(planAppleV7WeeklySteps(...input, async chunks => {
    if (++calls === 4) throw new Error('last identity unavailable');
    return nativeSha(chunks);
  }), failure('hash_unavailable'));
  assert.equal(calls, 4);
});
