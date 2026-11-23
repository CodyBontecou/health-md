import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import nativeWrite from './fixtures/desktop-agent-data-write-native-rust-v1.json' with { type: 'json' };

const fixtures = new URL('../../../apps/cli/tests/typescript-host/agent-data/ingest-replay/', import.meta.url);
const manifest = readFileSync(new URL('manifest.json', fixtures));
const { owner_date, sha256, byte_count } = JSON.parse(manifest);
const day = readFileSync(new URL('day.json', fixtures));
const golden = readFileSync(new URL('receipt.json', fixtures), 'utf8');
const role = 'private_local_agent_data_sqlite_ingest_replay';
const completeOverPartial = 'private_local_agent_data_sqlite_ingest_complete_over_partial';
const fresh = 'private_local_agent_data_sqlite_ingest_fresh_apple_v8';
const argv = ['--json', 'data', 'ingest'];
const unavailable = 'healthmd: private native Agent Data ingest replay unavailable\n';
const uncertain = 'healthmd: private native Agent Data ingest replay outcome unknown\n';
const missingArguments = nativeWrite.responses.ingest.missing;
const expected = Object.freeze({ ownerDate: owner_date, revisionId: sha256, byteCountDecimal: String(byte_count),
  completeRevisionPresent: true, partialRevisionPresent: false });

function setup(settlement, failClose = false, nativeRole = role, changedDay = false) {
  const stdout = [], stderr = [], calls = [];
  let spent = false;
  const lease = {
    async readManifest() { calls.push('manifest'); return new Uint8Array(manifest); },
    async readArtifactByteCount() { calls.push('count'); return String(byte_count); },
    async hashArtifact() { calls.push('hash'); return sha256; },
    async yieldToHost() {},
    async promote(request) {
      calls.push('promote');
      assert.deepEqual(request, { ownerDate: owner_date, byteCountDecimal: String(byte_count), sha256 });
      return settlement;
    },
    async readVerifiedArtifact(request) {
      calls.push('read');
      assert.deepEqual(request, { ownerDate: owner_date, byteCountDecimal: String(byte_count), sha256 });
      const bytes = new Uint8Array(day);
      if (changedDay) bytes[0] = 32;
      return bytes;
    },
    async hashIndexInput(bytes) {
      calls.push('index-hash');
      return createHash('sha256').update(bytes).digest('hex');
    },
    async promoteFresh(request, index) {
      calls.push('fresh');
      assert.deepEqual(request, { ownerDate: owner_date, byteCountDecimal: String(byte_count), sha256 });
      assert.equal(index.artifact.artifact_id, sha256);
      assert.equal(index.artifact.record_count_decimal, '1');
      assert.equal(index.records.length, 1);
      assert.deepEqual(index.records[0].locator, { type: 'json_pointer', pointer: '/activity/steps' });
      assert.equal(index.records[0].owner_date, owner_date);
      return settlement;
    },
    async close() { calls.push('close'); if (failClose) throw Error('close failed'); },
  };
  const capability = Object.freeze({
    role: nativeRole,
    async take() {
      if (spent) throw Error('spent');
      spent = true;
      return lease;
    },
  });
  return { stdout, stderr, calls, capability, output: {
    stdout: { write(text) { assert.equal(calls.at(-1), 'close'); stdout.push(text); } },
    stderr: { write(text) { stderr.push(text); } },
  } };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} routes only the exact native-owned selector`, async () => {
    let taken = 0;
    const capability = Object.freeze({ role, async take() { ++taken; throw Error(); } });
    const cases = [
      [argv, Object.create({ localAgentDataIngestReplay: capability })],
      [argv, {}],
      [[...argv, '--database', '/private/synthetic.sqlite'], { localAgentDataIngestReplay: capability }],
      [['data', 'ingest'], { localAgentDataIngestReplay: capability }],
    ];
    for (const [words, capabilities] of cases) {
      const stdout = [], stderr = [];
      assert.equal(await run(words, {
        stdout: { write(text) { stdout.push(text); } },
        stderr: { write(text) { stderr.push(text); } },
      }, capabilities), 2);
      assert.deepEqual([stdout, stderr], [[missingArguments], []]);
    }
    const h = setup();
    assert.equal(await run(argv, h.output, {
      get localAgentDataIngestReplay() { ++taken; throw Error(); },
    }), 1);
    assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
    assert.equal(taken, 0);
  });

  test(`${run.name} reports the incumbent write failure only after proven rollback`, async () => {
    const h = setup(Object.freeze({ outcome: 'rolled_back' }));
    assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
    const [json] = h.stdout;
    assert.equal(Buffer.byteLength(json), 702);
    assert.equal(createHash('sha256').update(json).digest('hex'), '3afb744c5483a28b172f1489c3094b5cc058eb308e63c541c2eba16cf6b3eee6');
    assert.deepEqual(h.calls, ['manifest', 'count', 'hash', 'promote', 'close']);
    assert.deepEqual(h.stderr, []);
    assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
    assert.equal(h.stdout.length, 1);
    assert.deepEqual(h.stderr, [unavailable]);
  });

  test(`${run.name} releases the existing exact receipt after native commit and release`, async () => {
    const h = setup(Object.freeze({ outcome: 'committed', snapshot: expected }));
    assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 0);
    assert.deepEqual([h.stdout, h.stderr], [[golden], []]);
    assert.deepEqual(h.calls, ['manifest', 'count', 'hash', 'promote', 'close']);
  });

  test(`${run.name} distinguishes complete-over-partial and completed replay settlements`, async () => {
    const partial = Object.freeze({ ...expected, partialRevisionPresent: true });
    const scoped = setup(Object.freeze({ outcome: 'committed', snapshot: partial }), false, completeOverPartial);
    assert.equal(await run(argv, scoped.output, { localAgentDataIngestReplay: scoped.capability }), 0);
    assert.deepEqual(scoped.calls, ['manifest', 'count', 'hash', 'promote', 'close']);
    assert.deepEqual(scoped.stderr, []);
    assert.equal(scoped.stdout.length, 1);
    assert.equal(JSON.parse(scoped.stdout[0]).partition.partial_revision_present, true);

    for (const [nativeRole, snapshot] of [[role, partial], [completeOverPartial, expected]]) {
      const crossed = setup(Object.freeze({ outcome: 'committed', snapshot }), false, nativeRole);
      assert.equal(await run(argv, crossed.output, { localAgentDataIngestReplay: crossed.capability }), 1);
      assert.deepEqual(crossed.calls, ['manifest', 'count', 'hash', 'promote', 'close']);
      assert.deepEqual([crossed.stdout, crossed.stderr], [[], [uncertain]]);
    }
  });

  test(`${run.name} admits fresh Apple v8 only with verified content and closed native settlement`, async () => {
    const committed = Object.freeze({ outcome: 'committed', snapshot: expected });
    const partial = Object.freeze({ outcome: 'committed',
      snapshot: Object.freeze({ ...expected, partialRevisionPresent: true }) });
    const knownRollback = Object.freeze({ outcome: 'rolled_back' });
    const successfulCalls = ['manifest', 'count', 'hash', 'read', 'index-hash', 'index-hash', 'fresh', 'close'];
    for (const [settlement, failClose, changedDay, exitCode, stdout, stderr, calls] of [
      [committed, false, false, 0, [golden], [], successfulCalls],
      [knownRollback, false, false, 1, 'native rollback', [], successfulCalls],
      [committed, true, false, 1, [], [uncertain], successfulCalls],
      [partial, false, false, 1, [], [uncertain], successfulCalls],
      [committed, false, true, 1, [], [unavailable], ['manifest', 'count', 'hash', 'read', 'index-hash', 'close']],
    ]) {
      const h = setup(settlement, failClose, fresh, changedDay);
      assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), exitCode);
      assert.deepEqual([h.calls, h.stderr], [calls, stderr]);
      if (stdout === 'native rollback') {
        assert.equal(h.stdout.length, 1);
        assert.equal(createHash('sha256').update(h.stdout[0]).digest('hex'),
          '3afb744c5483a28b172f1489c3094b5cc058eb308e63c541c2eba16cf6b3eee6');
      } else {
        assert.deepEqual(h.stdout, stdout);
      }
    }
  });

  test(`${run.name} withholds outputs after unknown or lost native settlement`, async () => {
    for (const [settlement, failClose] of [
      [Object.freeze({ outcome: 'unknown' }), false],
      [Object.freeze({ outcome: 'committed', snapshot: expected }), true],
      [Object.freeze({ outcome: 'rolled_back', unrelated: true }), false],
      [Object.freeze({ outcome: 'committed', snapshot: {} }), false],
    ]) {
      const h = setup(settlement, failClose);
      assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
      assert.deepEqual([h.stdout, h.stderr], [[], [uncertain]]);
      assert.deepEqual(h.calls, ['manifest', 'count', 'hash', 'promote', 'close']);
    }
  });
}

const partialFixture = JSON.parse(readFileSync(new URL('partial-finalized-first-native-v1.json', fixtures), 'utf8'));
const partialRole = 'private_local_agent_data_sqlite_ingest_fresh_apple_v8_finalized_partial';
const partialProof = Object.freeze({
  ownerDate: '2026-03-15', revisionId: partialFixture.artifact_sha256, byteCountDecimal: '184',
  completeRevisionPresent: false, partialRevisionPresent: true, coveredOwnerDate: '2026-03-15',
});
const partialRaw = Buffer.from(partialFixture.artifact_utf8, 'utf8');
assert.equal(createHash('sha256').update(partialRaw).digest('hex'), partialFixture.artifact_sha256);
assert.equal(Buffer.byteLength(partialFixture.stdout_utf8), 766);
assert.equal(createHash('sha256').update(partialFixture.stdout_utf8).digest('hex'), partialFixture.stdout_sha256);
function partialHost({ manifestText = partialFixture.manifest_utf8,
  settlement = Object.freeze({ outcome: 'committed', snapshot: partialProof }),
  closeFailure = false, nativeRole = partialRole } = {}) {
  const stdout = [], stderr = [], calls = [];
  let acquired = false;
  const capability = Object.freeze({
    role: nativeRole,
    async take() {
      calls.push('take');
      if (acquired) throw Error('spent');
      acquired = true;
      return {
        async readManifest() { calls.push('manifest'); return new Uint8Array(Buffer.from(manifestText)); },
        async readArtifactByteCount() { calls.push('count'); return '184'; },
        async hashArtifact() { calls.push('hash'); return partialFixture.artifact_sha256; },
        async yieldToHost() {},
        async readVerifiedArtifact(value) {
          calls.push('read');
          assert.deepEqual(value, { ownerDate: partialProof.ownerDate, byteCountDecimal: '184', sha256: partialProof.revisionId });
          return new Uint8Array(partialRaw);
        },
        async hashIndexInput(bytes) { calls.push('index-hash'); return createHash('sha256').update(bytes).digest('hex'); },
        async promoteFresh(value, index) {
          calls.push('promote');
          assert.equal(index.records.length, 1);
          assert.equal(index.records[0].record_id, partialFixture.record_id);
          assert.equal(index.records[0].owner_date, value.ownerDate);
          assert.equal(index.records[0].capture_status, 'partial');
          assert.equal(index.artifact.capture_status, 'partial');
          assert.equal(index.artifact.artifact_id, value.sha256);
          return settlement;
        },
        async close() { calls.push('close'); if (closeFailure) throw Error('closed outcome unproved'); },
      };
    },
  });
  return { capability, calls, stdout, stderr, output: { stdout: { write(v) { stdout.push(v); } },
    stderr: { write(v) { stderr.push(v); } } } };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} closes the native finalized partial lease before the exact first-ingest receipt`, async () => {
    const h = partialHost();
    assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 0);
    assert.deepEqual(h.stdout, [partialFixture.stdout_utf8]);
    assert.deepEqual(h.stderr, []);
    assert.deepEqual(h.calls, ['take', 'manifest', 'count', 'hash', 'read', 'index-hash', 'index-hash', 'promote', 'close']);
    h.stdout.length = 0;
    assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
    assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
    assert.equal(h.calls.filter(call => call === 'promote').length, 1);
  });

  test(`${run.name} refuses crossed or nonfinalized partial roles before upload access`, async () => {
    const cases = [
      { nativeRole: fresh },
      { manifestText: partialFixture.manifest_utf8.replace('"finalized": true', '"finalized": false') },
      { manifestText: partialFixture.manifest_utf8.replace('"type": "partial"', '"type": "complete"') },
      { manifestText: partialFixture.manifest_utf8.replace('"2026-03-15"', '"2026-03-16"') },
    ];
    for (const options of cases) {
      const h = partialHost(options);
      assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
      assert.deepEqual([h.stdout, h.stderr], [[], [unavailable]]);
      assert.deepEqual(h.calls, ['take', 'manifest', 'close']);
    }
    const occupied = partialHost();
    assert.equal(await run(argv, occupied.output, {}), 2);
    assert.deepEqual([occupied.stdout, occupied.stderr, occupied.calls], [[missingArguments], [], []]);
  });

  test(`${run.name} withholds an unproved partial write or incompatible settlement without retry`, async () => {
    const badFacts = Object.freeze({ ...partialProof, coveredOwnerDate: '2026-03-16' });
    for (const options of [
      { closeFailure: true },
      { settlement: Object.freeze({ outcome: 'unknown' }) },
      { settlement: Object.freeze({ outcome: 'committed', snapshot: badFacts }) },
    ]) {
      const h = partialHost(options);
      assert.equal(await run(argv, h.output, { localAgentDataIngestReplay: h.capability }), 1);
      assert.deepEqual([h.stdout, h.stderr], [[], [uncertain]]);
      assert.equal(h.calls.filter(call => call === 'promote').length, 1);
      assert.equal(h.calls.at(-1), 'close');
    }
  });
}
