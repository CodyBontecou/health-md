import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planAppleV11Mixed } from '../dist/operations/internal/apple-v11-mixed-plan.js';

const fixtures = new URL(
  '../../../apps/apple/Packages/HealthMdJavaScriptHost/Tests/HealthMdJavaScriptHostTests/Fixtures/',
  import.meta.url,
);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async chunks => sha(Buffer.concat(chunks));
const encode = value => Buffer.from(JSON.stringify(value));
const active = { isCancelled: () => false };

function fixture(name, digest) {
  const bytes = readFileSync(new URL(name, fixtures));
  assert.equal(sha(bytes), digest);
  return JSON.parse(bytes).cases;
}

const dailyCases = fixture('apple-v11-daily-formats-oracle-v1.json',
  '87bb37c8094c27d20f7c95add79fae4e7b815025e81c0cb1871326e0c30c8bd2');
const ranges = fixture('apple-v11-complete-range-render-oracle-v1.json',
  '02f65df934f3d5fcc6f67e48a3f5c077d59897ff93a750cdc86153169194d79c');

function foldCompanions() {
  const daily = JSON.parse(dailyCases.find(row => row.name === 'daily-fold-organized').request_utf8);
  const range = ranges.map(row => JSON.parse(row.request_utf8)).find(row => row.calendar_timezone === 'America/New_York');
  Object.assign(daily, { request_id: range.request_id, session_id: range.session_id });
  Object.assign(range, {
    base_directory: 'Health/Été',
    output: { formats: daily.presentation.formats.slice(), organize_formats_into_folders: false },
  });
  return { daily, range };
}

test('Apple v11 companions precede the range and match one Rust plan including every artifact identity', async () => {
  const { daily, range } = foldCompanions();
  const dailyInput = encode(daily);
  const rangeInput = encode(range);
  const offers = [];
  const { plan, artifactBytes } = await planAppleV11Mixed(dailyInput, rangeInput, async chunks => {
    const digest = await hash(chunks);
    offers.push(digest);
    // The comparison owns both projections before calling a native digest provider.
    dailyInput.fill(0);
    rangeInput.fill(0);
    return digest;
  }, active);

  assert.equal(plan.request_id, 'complete-fold-render');
  assert.equal(plan.session_id, 'complete-fold');
  assert.equal(plan.total_byte_count, 125_356);
  assert.equal(plan.items.length, 16);
  const transcript = plan.items.map((item, index) => {
    assert.equal(sha(artifactBytes[index]), item.sha256);
    assert.equal(artifactBytes[index].byteLength, item.byte_count);
    return [item.artifact_id, item.relative_path, item.sha256, item.byte_count, item.media_type, item.write_mode];
  });
  assert.equal(sha(JSON.stringify(transcript)), '22762c0b9de75fc9a79c3b7be2e0301e292d5b92837d8c519894df372455dd46');
  assert.deepEqual(offers, plan.items.flatMap(item => [item.sha256, item.artifact_id]));
});

test('mixed Apple v11 planning rejects crossed identity, format, and portable paths', async () => {
  const faults = [
    ({ range }) => { range.session_id = 'other-session'; },
    ({ range }) => { range.output.formats = ['csv', 'json', 'markdown']; },
    ({ daily }) => {
      daily.days[0].paths.json = 'Health/Été/rollups/range/2026-10-31_to_2026-11-03.json';
    },
  ];
  for (const fault of faults) {
    const input = foldCompanions();
    fault(input);
    await assert.rejects(planAppleV11Mixed(encode(input.daily), encode(input.range), hash, active),
      { message: 'invalid_mixed_plan' });
  }
});

test('cancelling during range hashing withholds the complete mixed operation', async () => {
  const { daily, range } = foldCompanions();
  let offers = 0;
  await assert.rejects(planAppleV11Mixed(encode(daily), encode(range),
    async chunks => { offers += 1; return hash(chunks); }, { isCancelled: () => offers > 24 }),
  { message: 'cancelled' });
  assert.equal(offers, 25);
});
