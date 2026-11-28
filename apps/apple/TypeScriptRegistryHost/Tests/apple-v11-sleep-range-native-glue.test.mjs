import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const fixtures = new URL('../HostConformance/Fixtures/', import.meta.url);
const archived = readFileSync(new URL('healthmd-apple-v11-sleep-range.ios.js', fixtures), 'utf8');
const preview = readFileSync(new URL('healthmd-apple-v11-sleep-range-preview.ios.js', fixtures), 'utf8');
const bytes = readFileSync(new URL('apple-v11-sleep-range-oracle-v1.json', fixtures));
const sha256 = input => createHash('sha256').update(input).digest('hex');
assert.equal(sha256(archived), '5cccac1fdd0d719b1e4e1982e066f267c1cf81dacc3489d5c63a5b5912cabef9');
assert.equal(sha256(bytes), '702a0bb99bf84f5ea7f32ae37a1134c70753ab8e9e23a6e83b467635827ba9ed');
const { cases } = JSON.parse(bytes);

async function verifyRangeCallable(script, maintainedCases = []) {
  let callable;
  let activeToken;
  let rejectHash = false;
  const offers = [];
  const replies = [];
  const context = {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleV11SleepRangeCallable');
      callable = factory();
    },
    __healthmdAppleV11SleepRangeHash(token, hex) {
      assert.equal(token, activeToken);
      assert.ok(hex.length < 2 * (maintainedCases.length ? 524288 : 4096));
      assert.ok(hex.length > 0 && hex.length % 2 === 0);
      assert.doesNotMatch(hex, /[^0-9a-f]/u);
      const bytes = Buffer.from(hex, 'hex');
      const digest = sha256(bytes);
      offers.push({ byte_count: bytes.length, sha256: digest });
      return rejectHash ? null : digest;
    },
    __healthmdAppleV11SleepRangeComplete(token, response) {
      assert.equal(token, activeToken);
      replies.push(response);
    },
  };
  runInNewContext(script, context);

  async function send(token, request) {
    activeToken = token;
    offers.length = replies.length = 0;
    await callable.execute(token, request);
    assert.equal(replies.length, 1);
    return replies[0];
  }
  for (const [index, entry] of cases.entries()) {
    const response = await send('synthetic-' + index, entry.request_utf8);
    assert.deepEqual(JSON.parse(response), entry.plan);
    assert.equal(offers.length, entry.plan.items.length * 2);
    assert.deepEqual(offers.map(value => value.sha256),
      entry.plan.items.flatMap(item => [item.sha256, item.artifact_id]));
  }
  for (const entry of maintainedCases) {
    const result = JSON.parse(await send('duration-cohort', entry.request_utf8));
    assert.equal(result.total_byte_count, entry.items.reduce((sum, item) => sum + item.byte_count, 0));
    assert.deepEqual(result.items.map(({ content_base64: body, ...item }) => {
      const bytes = Buffer.from(body, 'base64');
      assert.equal(bytes.length, item.byte_count);
      assert.equal(sha256(bytes), item.sha256);
      return item;
    }), entry.items);
    assert.deepEqual(offers.map(value => value.sha256),
      entry.items.flatMap(item => [item.sha256, item.artifact_id]));
  }
  const longest = maintainedCases.find(entry => JSON.parse(entry.request_utf8).interface_version === 4 &&
    entry.request_utf8.length > 80_000);
  if (longest) {
    const paddedRange = longest.request_utf8.padEnd(262_144, ' ');
    const result = JSON.parse(await send('full-range-request-limit', paddedRange));
    assert.deepEqual(result.items.map(item => item.sha256), longest.items.map(item => item.sha256));
    assert.equal(offers.length, 8);
    assert.equal(await send('oversized-range-request', paddedRange + ' '), null);
    assert.equal(offers.length, 0);
  }
  const maximum = cases.at(-1);
  const padded = maximum.request_utf8.padEnd(4096, ' ');
  assert.deepEqual(JSON.parse(await send('request-limit', padded)), maximum.plan);
  assert.equal(offers.length, 8);
  assert.equal(await send('oversized', padded + ' '), null);
  assert.equal(offers.length, 0);
  assert.equal(await send('refused', '{}'), null);
  assert.equal(offers.length, 0);
  rejectHash = true;
  assert.equal(await send('retire-runtime', cases[0].request_utf8), undefined);
  assert.equal(offers.length, 1);
  rejectHash = false;
  assert.deepEqual(JSON.parse(await send('retry', cases[0].request_utf8)), cases[0].plan);
  assert.equal(offers.length, 2);
  assert.equal(context.nativeModuleProxy, undefined);
}

const cohortBytes = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-duration-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(cohortBytes), 'de0c4343bac514211da4c1d88ffb946d458fbef2b2e2477f0072f13d66b321d8');
const clocks = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-clock-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(clocks), '8ad196b02eb0f44cedc0e1540b1ba014c02a8673d97567a4f1b4149fb86fbbc8');
const workouts = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-workout-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(workouts), '8c96cd673b2a7fa6d90cd542e1aaa71e1340d43ffdf2658971a53f24ab4de46a');
const activity = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-activity-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(activity), '7f516c9a03013f71d247b3a2b589aa1c17aa3d029ffd63d38d7119f8418c6460');
const cardiorespiratory = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-cardiorespiratory-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(cardiorespiratory), '7ed0c0e4130e48f0e9228195ed01d38cc5abd6895e820a076171531d79e88c76');
const numeric = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-numeric-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(numeric), '29ed93d7545dae2fc1155838cf759b761e461be6e1da877c612e7bf7cda1af3d');
const symptoms = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-symptoms-other-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(symptoms), 'e5ee6a2659c82e88b3811bc24ddf3d894a81ce9e27167c4356a5346a8c2887da');
const complete = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-complete-range-render-oracle-v1.json',
  import.meta.url));
assert.equal(sha256(complete), '02f65df934f3d5fcc6f67e48a3f5c077d59897ff93a750cdc86153169194d79c');
const cohort = [cohortBytes, clocks, workouts, activity, cardiorespiratory, numeric, symptoms, complete].flatMap(bytes => JSON.parse(bytes).cases);
assert.equal(cohort.length, 17);
for (const [type, script, maintainedCases] of [['archived', archived, []], ['preview', preview, cohort]]) {
  test(`the ${type} iOS callable preserves Rust results and both ordered SHA offers per artifact`,
    () => verifyRangeCallable(script, maintainedCases));
}
