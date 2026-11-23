import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { serializeDesktopJson } from '../dist/desktop/json.js';
import { decodeAgentDataIngestManifest } from '../dist/operations/agent-data-ingest-manifest.js';
import { planAgentDataIngestPromotion } from '../dist/operations/agent-data-ingest-promotion.js';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';
const fixture = readFileSync(new URL('./fixtures/agent-data-ingest-promotion-native-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(fixture).digest('hex'),
  'e00c3a2d61b4340d48def75764bfc4c075222ca19ec9e9e6b9b5fdfd2398f7ad');
const { cases } = JSON.parse(fixture);

function run(manifest, preimage) {
  const input = [
    { probe: 1 }, { version: 1, role: 'ingest_promotion_compare' },
    { manifest, preimage }, { close: true },
  ].map(value => JSON.stringify(value)).join('\n') + '\n';
  return spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', env: { PATH: '' }, timeout: 10_000,
  });
}

function assertPlan(actual, row) {
  assert.deepEqual(actual.revision, row.revision);
  assert.deepEqual(actual.supersession, row.supersession);
  const stdout = Buffer.from(serializeDesktopJson(actual.receipt, 2) + '\n');
  assert.deepEqual(stdout, Buffer.from(row.native_stdout_base64, 'base64'));
}

for (const row of cases) {
  test(`Agent Data promotion matches the native transaction for ${row.name}`, async () => {
    const parsed = await decodeAgentDataIngestManifest(Buffer.from(row.manifest_base64, 'base64'), 'local', async () => {});
    assert.equal(parsed.status, 'valid');
    const reversed = Object.freeze(row.preimage.toReversed().map(value => Object.freeze({
      ...value, coveredOwnerDates: value.coveredOwnerDates === null ? null : Object.freeze(value.coveredOwnerDates),
    })));
    assertPlan(planAgentDataIngestPromotion(parsed.manifest, reversed), row);
    const child = run(row.manifest_base64, row.preimage);
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.equal(child.stderr, '');
    const [probe, plan, extra] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    assert.equal(extra, undefined);
    assertPlan(plan, row);
  });
}

test('the native preimage must contain valid and distinct revision and sequence identities', async () => {
  const row = cases.find(item => item.preimage.length >= 2);
  const [first, second] = row.preimage;
  const bytes = Buffer.from(row.manifest_base64, 'base64');
  const parsed = await decodeAgentDataIngestManifest(bytes, 'local', async () => {});
  assert.equal(parsed.status, 'valid');
  for (const preimage of [
    [first, first],
    [first, { ...second, ingestSequence: first.ingestSequence }],
    [{ ...first, ingestSequence: '9223372036854775808' }],
    [{ ...first, completeness: 'partial', coveredOwnerDates: null }],
  ]) {
    assert.throws(() => planAgentDataIngestPromotion(parsed.manifest, preimage), /^Error: invalid native ingest revision/);
  }
  const child = run(row.manifest_base64, [first, first]);
  assert.equal(child.status, 2);
  assert.equal(child.stderr, 'Private Agent Data runner unavailable.\n');
  const [probe, extra] = child.stdout.trimEnd().split('\n');
  assert.equal(JSON.parse(probe).version, 1);
  assert.equal(extra, undefined);
});
