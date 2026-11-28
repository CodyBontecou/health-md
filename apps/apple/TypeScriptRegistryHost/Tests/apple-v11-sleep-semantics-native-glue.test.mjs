import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL('../HostConformance/Fixtures/healthmd-apple-v11-sleep-semantics.ios.js', import.meta.url), 'utf8');
const fixture = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-range-utc-registry3-oracle-v1.json',
  import.meta.url));
const namedZones = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-range-named-zones-registry3-oracle-v1.json',
  import.meta.url));
const disabledOutput = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-range-disabled-output-oracle-v1.json',
  import.meta.url));
const durationCohort = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-duration-cohort-registry3-oracle-v1.json',
  import.meta.url));
const sleepClock = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-sleep-clock-registry3-oracle-v1.json',
  import.meta.url));
const workouts = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-workout-native-session-registry3-oracle-v1.json',
  import.meta.url));
const activity = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-activity-range-semantic-oracle-v1.json',
  import.meta.url));
const cardiorespiratory = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-cardiorespiratory-range-semantic-oracle-v1.json',
  import.meta.url));
const numeric = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-numeric-range-semantic-oracle-v1.json',
  import.meta.url));
const symptoms = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-symptoms-other-range-semantic-oracle-v1.json',
  import.meta.url));
const complete = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-complete-range-semantic-oracle-v1.json',
  import.meta.url));
const daily = readFileSync(new URL(
  '../../Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/apple-v11-daily-semantic-oracle-v1.json',
  import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');
const frame = step => (step.op === 'semantic_open' ? 'open\n' : 'batch\n') + step.json;

function host() {
  const completions = new Map();
  let callable;
  vm.runInNewContext(script, {
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleV11SleepSemanticsCallable');
      callable = factory();
    },
    __healthmdAppleV11SleepSemanticsComplete(token, response) {
      assert.equal(completions.has(token), false);
      completions.set(token, response);
    },
  });
  return {
    async send(token, request) {
      await callable.execute(token, request);
      assert.equal(completions.has(token), true);
      return completions.get(token);
    },
  };
}

test('the packaged semantic callable matches all sealed Rust response hashes', async () => {
  assert.equal(sha(fixture), '92feef554033dfd13d783271bbf2045734dc6531a605a5ed48ad8103d00ef0eb');
  assert.equal(sha(namedZones), '649284c861d928e81cdfd36af5187be963ae4bdd17aee5449864e16ab93d1205');
  assert.equal(sha(disabledOutput), 'f226851fd3da530c4695d9e47352e2b92869a3cca9f9ca911a6f7d29bbfbffcb');
  assert.equal(sha(durationCohort), 'b1e74748b02833fb538ed0c72b87afe47e932bfc8349850aca58a5909d744dae');
  assert.equal(sha(sleepClock), '3b399528b93f7e6430011537337937c6467323d01970f744152ebc44000cc1c5');
  assert.equal(sha(workouts), '3440e79462abe8c41d4ccee014641736d435cb47946f8c61590348e0d04970ce');
  assert.equal(sha(activity), '4de1bc5fb4dce2089d61b7d65704ea1fae7d101e4960b1488cea4bc89a1f1519');
  assert.equal(sha(cardiorespiratory), '67081b018110d25c2914de4bd037fe18312d4e38fcc9ee02c7876d561c97e0d8');
  assert.equal(sha(numeric), 'ec7ca08c22f0bce3e9dbcda01d34b4461d35d6c4a1050fd32088203b5bb7b2e4');
  assert.equal(sha(symptoms), '1ccd57cb04a1998c17a414b16abd696e70398a94f5496f38e40443958a9a5ed3');
  assert.equal(sha(complete), '78d0b996a55bc8ccb7a9866e2424b0f440708da966355f5ab46ca7e3e617da78');
  const cases = [...JSON.parse(fixture).cases, ...JSON.parse(namedZones).cases,
    ...[disabledOutput, durationCohort, sleepClock, workouts, activity, cardiorespiratory, numeric, symptoms, complete].flatMap(bytes =>
      JSON.parse(bytes).cases.filter(({ steps }) => steps.every(step => !step.cancelled)))];
  assert.deepEqual(cases.map(({ steps }) => steps.length - 1), [2, 3, 31, 3, 3, 3, 3, 3, 3, 3, 31, 3, 31, 3, 31, 3, 7, 3, 7, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
  for (const { steps, results } of cases) {
    const bridge = host();
    assert.equal(await bridge.send('open', frame(steps[0])), 'open');
    for (let index = 1; index < steps.length; index++) {
      const response = await bridge.send(String(index), frame(steps[index]));
      assert.equal(Buffer.byteLength(response), results[index].byte_count);
      assert.equal(sha(response), results[index].sha256);
    }
  }
});

test('the callable refuses unsupported, overlapping and malformed frames without a stale response', async () => {
  const [{ steps, results }] = JSON.parse(fixture).cases;
  const bridge = host();
  assert.equal(await bridge.send('bad-route', 'render\n{}'), null);
  assert.equal(await bridge.send('too-large', 'batch\n' + 'x'.repeat(131073)), null);
  assert.equal(await bridge.send('unopened', frame(steps[1])), null);
  const [opened, busy] = await Promise.all([
    bridge.send('open', frame(steps[0])),
    bridge.send('overlap', frame(steps[1])),
  ]);
  assert.equal(opened, 'open');
  assert.equal(busy, null);
  assert.equal(sha(await bridge.send('batch-1', frame(steps[1]))), results[1].sha256);
  assert.equal(await bridge.send('malformed', 'batch\n{'), null);
  assert.equal(await bridge.send('retired', frame(steps[2])), null);

  const retry = host();
  assert.equal(await retry.send('open', frame(steps[0])), 'open');
  assert.equal(sha(await retry.send('batch-1', frame(steps[1]))), results[1].sha256);
  assert.equal(sha(await retry.send('batch-2', frame(steps[2]))), results[2].sha256);
});

test('the packaged callable matches native daily semantics and closes a refused session', async () => {
  assert.equal(sha(daily), '75d9cb14a8a17460a2624f714a1039474ad86f3635ab13dcd58a3f1db1b3cca2');
  for (const { steps, results } of JSON.parse(daily).cases.filter(({ steps }) => steps.every(step => !step.cancelled))) {
    const bridge = host();
    assert.equal(await bridge.send('open', frame(steps[0])), 'open');
    for (let index = 1; index < steps.length; index++) {
      const result = await bridge.send(String(index), frame(steps[index]));
      const expected = results[index];
      if (!expected.ok) {
        assert.equal(result, null);
        assert.equal(await bridge.send('closed', frame(steps[index + 1])), null);
        break;
      }
      assert.equal(Buffer.byteLength(result), expected.byte_count);
      assert.equal(sha(result), expected.sha256);
    }
  }
});
