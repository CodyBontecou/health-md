import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AppleV11WorkoutRangeFailure, reduceAppleV11WorkoutRange } from '../dist/operations/apple-v11-workout-range-semantics.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/apple-v11-workout-range-native-v1.json', import.meta.url)));
const reduce = (configuration, batch) => reduceAppleV11WorkoutRange(Buffer.from(configuration), Buffer.from(batch));
const failure = code => error => error instanceof AppleV11WorkoutRangeFailure && error.code === code;

test('v3 workout range reduces both original typed batches to exact native range-row bytes', async () => {
  for (const item of fixture.v3) {
    assert.equal(JSON.stringify(await reduce(item.configuration, item.batch)), item.projection, item.id);
  }
  const item = fixture.v3[0];
  const records = JSON.parse(item.batch);
  records.records[0].weight.decimal = '1000';
  const actual = await reduce(item.configuration, JSON.stringify(records));
  const bits = Buffer.alloc(8);
  bits.writeDoubleBE((100 * 1000 + 200 * 1800) / 2800);
  assert.equal(actual.values[0].primary_value.number.bits, bits.toString('hex'));
  assert.equal(actual.values[3].primary_value.number.bits, '4062c00000000000');
});

test('v3 rejects each archived malformed weight and clean calls retain their exact output', async () => {
  const item = fixture.v3[0];
  for (const retry of fixture.v3_hidden_retries) {
    const input = JSON.parse(item.batch);
    input.records[0].weight = retry.weight;
    const raw = JSON.stringify(input);
    assert.equal(createHash('sha256').update(raw).digest('hex'), retry.batch_sha256);
    await assert.rejects(reduce(item.configuration, raw), failure(retry.error));
    assert.equal(JSON.stringify(await reduce(item.configuration, item.batch)), item.projection);
  }
});

test('historical v2 and out-of-scope batches cannot use the private v3 reducer', async () => {
  const visible = fixture.v3[1];
  const previous = JSON.parse(fixture.v2.original_projection);
  assert.equal(previous.values.find(row => row.output_key === 'workout_max_heart_rate').rule, 'sum');
  await assert.rejects(reduce(fixture.v2.configuration, visible.batch), failure('unsupported_authority'));
  const config = JSON.parse(visible.configuration);
  config.registry_sha256 = JSON.parse(fixture.v2.configuration).registry_sha256;
  await assert.rejects(reduce(JSON.stringify(config), visible.batch), failure('unsupported_authority'));

  const batch = JSON.parse(visible.batch);
  batch.final_batch = false;
  await assert.rejects(reduce(visible.configuration, JSON.stringify(batch)), failure('unsupported_scope'));
  batch.final_batch = true;
  batch.records[0].value.unit.id = 'watt';
  await assert.rejects(reduce(visible.configuration, JSON.stringify(batch)), failure('unsupported_scope'));
  await assert.rejects(reduce(visible.configuration, visible.batch.replace('"batch_index":0', '"batch_index":0,"batch_index":0')),
    failure('unsupported_scope'));
});
