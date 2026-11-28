import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const packageRoot = new URL('../../Packages/HealthMdJavaScriptHost/', import.meta.url);
const bundle = readFileSync(new URL('Sources/HealthMdJavaScriptHost/Resources/apple-v11-mixed-plan-host.js', packageRoot));
const glue = readFileSync(new URL('../JavaScript/apple-v11-mixed-native-glue.js', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(bundle), '9573bc8a314f9dc6b6a52a8c957f91bd2af7615e502b79e5eca3320d5cdf2f26');

function cases(filename, digest) {
  const resource = 'Tests/HealthMdJavaScriptHostTests/Fixtures/' + filename;
  const bytes = readFileSync(new URL(resource, packageRoot));
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes).cases;
}

const dailyCases = cases('apple-v11-daily-formats-oracle-v1.json',
  '87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2');
const rangeCases = cases('apple-v11-complete-range-render-oracle-v1.json',
  '02f65df934f3d5fcc6f67e48a3f5c077d59897ff93a750cdc86153169194d79c');

function foldedRequest() {
  const daily = JSON.parse(dailyCases.find(row => row.name === 'daily-fold-organized').request_utf8);
  const range = rangeCases.map(row => JSON.parse(row.request_utf8)).find(row => row.calendar_timezone === 'America/New_York');
  Object.assign(daily, { request_id: range.request_id, session_id: range.session_id });
  Object.assign(range, {
    base_directory: 'Health/Été',
    output: { formats: daily.presentation.formats.slice(), organize_formats_into_folders: false },
  });
  return JSON.stringify([JSON.stringify(daily), JSON.stringify(range)]);
}

function driver(refuseHash = false) {
  const token = 'mixed-test-token';
  let callable;
  let response;
  let completions = 0;
  let offers = [];
  const context = vm.createContext({
    RN$registerCallableModule(name, factory) {
      assert.equal(name, 'AppleV11MixedCallable');
      callable = factory();
    },
    __healthmdAppleV11MixedHash(actualToken, hex) {
      assert.equal(actualToken, token);
      assert.match(hex, /^(?:[0-9a-f]{2})+$/u);
      const digest = sha(Buffer.from(hex, 'hex'));
      offers.push(digest);
      return refuseHash ? null : digest;
    },
    __healthmdAppleV11MixedComplete(actualToken, value) {
      assert.equal(actualToken, token);
      completions += 1;
      response = value;
    },
  });
  vm.runInContext(Buffer.concat([bundle, glue]).toString('utf8'), context);
  return async request => {
    completions = 0;
    offers = [];
    await callable.execute(token, request);
    assert.equal(completions, 1);
    return { response, offers };
  };
}

test('the mixed RN callable closes the exact daily-and-range Rust transcript', async () => {
  const { response, offers } = await driver()(foldedRequest());
  const plan = JSON.parse(response);
  assert.equal(plan.items.length, 16);
  assert.equal(plan.total_byte_count, 125_356);
  assert.equal(plan.request_id, 'complete-fold-render');
  assert.equal(plan.session_id, 'complete-fold');
  const transcript = plan.items.map(({ artifact_id, relative_path, sha256, byte_count, media_type, write_mode, content_base64 }) => {
    const body = Buffer.from(content_base64, 'base64');
    assert.equal(body.length, byte_count);
    assert.equal(sha(body), sha256);
    return [artifact_id, relative_path, sha256, byte_count, media_type, write_mode];
  });
  assert.equal(sha(JSON.stringify(transcript)), '22762c0b9de75fc9a79c3b7be2e0301e292d5b92837d8c519894df372455dd46');
  assert.deepEqual(offers, plan.items.flatMap(item => [item.sha256, item.artifact_id]));
});

test('the mixed RN callable separates input refusal from native hash failure', async () => {
  assert.deepEqual(await driver()('["only-one-frame"]'), { response: null, offers: [] });
  const failure = await driver(true)(foldedRequest());
  assert.equal(failure.response, undefined);
  assert.equal(failure.offers.length, 1);
});
