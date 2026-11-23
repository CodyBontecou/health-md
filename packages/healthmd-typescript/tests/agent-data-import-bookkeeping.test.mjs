import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  deriveInitialAgentDataContentRevision, planAgentDataImport,
} from '../dist/operations/agent-data-import-bookkeeping.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = async bytes => sha(bytes);
const input = readFileSync(new URL('./fixtures/agent-data-import-bookkeeping-native-v1.json', import.meta.url));
assert.equal(sha(input), 'e1370dda24e6941490f85222e0e87f5d7ccdd3607478f078b8d8560df497209e');
const { seeds, cases } = JSON.parse(input);
const dist = fileURLToPath(new URL('../dist', import.meta.url));
const runner = dist + '/desktop/internal/private-agent-data-runner.mjs';

function closed(frame) {
  const input = [
    { probe: 1 }, { version: 1, role: 'import_bookkeeping_compare' }, frame, { close: true },
  ].map(value => JSON.stringify(value)).join('\n') + '\n';
  return spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', env: { PATH: '' }, timeout: 12_000,
  });
}

function expected(row) {
  return { mutations: row.expected.mutations, receipt: Buffer.from(row.expected.receiptBase64, 'base64').toString('utf8') };
}

for (const { storeId, expected } of seeds) {
  test(`v1 native store seed ${storeId} derives the same exact content revision`, async () => {
    assert.equal(await deriveInitialAgentDataContentRevision(storeId, hash), expected);
  });
}

for (const row of cases) {
  test(`Directory bookkeeping matches ordinary Rust SQLite and CLI for ${row.name}`, async () => {
    assert.deepEqual(await planAgentDataImport(row.candidates, row.preimage, hash), expected(row));
    const child = closed({ candidates: row.candidates, preimage: row.preimage });
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    assert.equal(child.stderr, '');
    const [probe, reply, extra] = child.stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(probe.version, 1);
    assert.equal(extra, undefined);
    assert.deepEqual(reply, expected(row));
  });
}

test('legacy association history can be limited to the candidate paths and identities', async () => {
  const row = cases.find(item => item.name === 'second-history-flip');
  const paths = new Set(row.candidates.map(item => item.relativePath));
  const ids = new Set(row.candidates.filter(item => item.status === 'indexed').map(item => item.artifactId));
  const scoped = {
    ...row.preimage,
    existingArtifactIds: row.preimage.existingArtifactIds.filter(id => ids.has(id)),
    sources: row.preimage.sources.filter(source => paths.has(source.relativePath)),
    supersessions: row.preimage.supersessions.filter(edge => paths.has(edge.relativePath)),
  };
  assert.deepEqual(await planAgentDataImport(row.candidates, scoped, hash), expected(row));
});

test('revision hashing cannot mix detached SQLite state with later mutations to native inputs', async () => {
  const row = cases.find(item => item.name === 'multi-path-with-unordered-unicode-and-shared-bytes');
  const { candidates, preimage } = structuredClone(row);
  let hashes = 0;
  const plan = await planAgentDataImport(candidates, preimage, async value => {
    if (++hashes === 1) {
      candidates[1].artifactId = '0'.repeat(64);
      candidates.length = 0;
      preimage.indexRevision = 'overwritten';
      preimage.sources.length = 0;
      preimage.supersessions.length = 0;
    }
    return sha(value);
  });
  assert.ok(hashes > 1);
  assert.deepEqual(plan, expected(row));
});

test('exact SQLite counts round-trip past binary64 integer precision and refuse overflow', async () => {
  const base = cases[0].preimage;
  const candidate = { relativePath: 'large.json', status: 'indexed', artifactId: 'c'.repeat(64), recordCount: '5' };
  const large = { ...base, artifactCount: '9007199254740999', recordCount: '9007199254740998' };
  const result = await planAgentDataImport([candidate], large, hash);
  assert.match(result.receipt, /"artifact_count": 9007199254741000,\n/);
  assert.match(result.receipt, /"record_count": 9007199254741003,\n/);
  await assert.rejects(planAgentDataImport([candidate], {
    ...large, recordCount: '9223372036854775807',
  }, hash), /^Error: invalid native import count$/);
});

test('an invalid snapshot cannot initiate a revision hash or yield a sealed plan', async () => {
  const row = cases.find(item => item.name === 'same-path-repeat');
  const duplicates = { ...row.preimage, sources: [...row.preimage.sources, ...row.preimage.sources] };
  let hashes = 0;
  await assert.rejects(planAgentDataImport(row.candidates, duplicates, async bytes => {
    hashes++;
    return sha(bytes);
  }), /^Error: duplicate native import source$/);
  assert.equal(hashes, 0);
  const child = closed({ candidates: row.candidates, preimage: duplicates });
  assert.equal(child.status, 2, child.error?.message);
  assert.equal(child.stderr, 'Private Agent Data runner unavailable.\n');
  const [probe, extra] = child.stdout.trimEnd().split('\n');
  assert.equal(JSON.parse(probe).version, 1);
  assert.equal(extra, undefined);
});
