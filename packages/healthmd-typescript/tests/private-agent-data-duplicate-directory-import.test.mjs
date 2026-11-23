import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import nativeWrite from './fixtures/desktop-agent-data-write-native-rust-v1.json' with { type: 'json' };
import { writeDesktopJson } from '../dist/desktop/json.js';
import {
  executePrivateDuplicateDirectoryImport, PrivateDuplicateDirectoryImportFailure,
} from '../dist/desktop/private-agent-data-duplicate-directory-import.js';

const raw = readFileSync(new URL('./fixtures/duplicate-directory-import-native-v1.json', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(raw), '3a6de9779c99440f9f9f09aa5b24117d1fb6f032ff54f86f89a18c6f0e555ef8');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, 'd5ac9d9381d634a057aeacc1b36f8db5f4b23101fddf32ea43df5a4a1727aab8');
const initial = Object.freeze(fixture.initial_native_state);
const artifacts = Object.freeze(fixture.source_artifact_ids_in_order);
const observations = artifacts.flatMap((artifactId, ordinal) => artifactId === null ? [] : [{ ordinal, artifactId }]);
const expectedReads = ['readImportState', ...artifacts.flatMap((value, ordinal) => value === null
  ? ['classifySource:' + ordinal]
  : ['classifySource:' + ordinal, 'lookupDuplicate:' + ordinal, 'readSourceObservation:' + ordinal])];
const completion = Object.freeze({
  version: 1, outcome: 'committed', auditedImportCount: 2, observedSourceCount: 5,
  artifactCount: 5, recordCount: 8, indexRevision: initial.indexRevision,
});
const rollback = Object.freeze({
  version: 1, outcome: 'rolled_back', auditedImportCount: null, observedSourceCount: null,
  artifactCount: null, recordCount: null, indexRevision: null,
});
const failure = code => error => error instanceof PrivateDuplicateDirectoryImportFailure &&
  error.code === code && error.message === code;

function classified(ordinal) {
  const artifactId = artifacts[ordinal];
  return { version: 1, ordinal, kind: artifactId === null ? 'invalid' : 'recognized', artifactId };
}
function lookup(ordinal) {
  return { version: 1, ordinal, artifactId: artifacts[ordinal], present: true };
}
function observation(ordinal) {
  return { version: 1, ordinal, artifactId: artifacts[ordinal], associated: true, supersessions: 0 };
}

function host(override = {}) {
  const calls = [];
  let audits = 0;
  const handlers = {
    readImportState: () => initial,
    classifySource: classified,
    lookupDuplicate: lookup,
    readSourceObservation: observation,
    commitDuplicateAudit() { audits += 1; return completion; },
    ...override,
  };
  const methods = Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, async function (...args) {
    assert.equal(this, capability);
    calls.push(typeof args[0] === 'number' ? name + ':' + args[0] : name);
    return handler(...args);
  }]));
  const capability = Object.freeze({ schema: 'healthmd.native_duplicate_directory_import', schemaVersion: 1, ...methods });
  return { calls, capability, auditCount: () => audits };
}

test('exact native receipt is independently derived after ordered read-only admission and one audit', async () => {
  for (let repeat = 0; repeat < 2; repeat++) {
    const own = host({
      commitDuplicateAudit(prepared) {
        assert.deepEqual(prepared, { schemaVersion: 1, indexRevision: initial.indexRevision, auditedImportCount: 1,
          scannedFileCount: 6, invalidOrdinal: 2, observations });
        assert.ok(Object.isFrozen(prepared) && Object.isFrozen(prepared.observations));
        assert.ok(prepared.observations.every(Object.isFrozen));
        return completion;
      },
    });
    const receipt = await executePrivateDuplicateDirectoryImport(own.capability);
    let stdout = '';
    writeDesktopJson(receipt, { stdout: { write(data) { stdout += data; } }, stderr: { write() { assert.fail('stderr'); } } });
    assert.equal(stdout, fixture.stdout_utf8);
    assert.equal(Buffer.byteLength(stdout), fixture.stdout_bytes);
    assert.equal(sha(stdout), fixture.stdout_sha256);
    assert.deepEqual(own.calls, [...expectedReads, 'commitDuplicateAudit']);
  }
});

test('unknown source, new artifact, nonmatching association and incompatible state cannot open an audit', async () => {
  for (const [override, last] of [
    [{ readImportState: () => ({ ...initial, auditedImportCount: 2 }) }, 'readImportState'],
    [{ classifySource: ordinal => ({ ...classified(ordinal), ordinal: ordinal + 1 }) }, 'classifySource:0'],
    [{ classifySource: ordinal => ordinal === 2 ? { ...classified(ordinal), kind: 'ignored' } : classified(ordinal) }, 'classifySource:2'],
    [{ lookupDuplicate: ordinal => ({ ...lookup(ordinal), present: false }) }, 'lookupDuplicate:0'],
    [{ lookupDuplicate: ordinal => ({ ...lookup(ordinal), artifactId: '0'.repeat(64) }) }, 'lookupDuplicate:0'],
    [{ readSourceObservation: ordinal => ({ ...observation(ordinal), associated: false }) }, 'readSourceObservation:0'],
    [{ readSourceObservation: ordinal => ({ ...observation(ordinal), supersessions: 1 }) }, 'readSourceObservation:0'],
    [{ classifySource: ordinal => ordinal === 1 ? { ...classified(0), ordinal } : classified(ordinal) }, 'classifySource:1'],
  ]) {
    const own = host(override);
    await assert.rejects(executePrivateDuplicateDirectoryImport(own.capability), failure('outside_scope'));
    assert.equal(own.calls.at(-1), last);
    assert.equal(own.auditCount(), 0);
  }
});

test('malformed ownership and native preflight accessors fail closed before any audit', async () => {
  const own = host();
  let getterReads = 0;
  for (const data of [
    Object.create(own.capability),
    Object.freeze({ ...own.capability, path: 'unadmitted' }),
    Object.freeze({ ...own.capability, get classifySource() { getterReads += 1; return own.capability.classifySource; } }),
  ]) await assert.rejects(executePrivateDuplicateDirectoryImport(data), failure('native_unavailable'));
  await assert.rejects(executePrivateDuplicateDirectoryImport({ ...own.capability }), failure('outside_scope'));
  assert.deepEqual(own.calls, []);
  const malformed = host({ classifySource(ordinal) {
    return { ...classified(ordinal), get hidden() { getterReads += 1; throw Error('native data'); } };
  } });
  await assert.rejects(executePrivateDuplicateDirectoryImport(malformed.capability), failure('native_unavailable'));
  assert.equal(getterReads, 0);
  assert.equal(malformed.auditCount(), 0);
});

test('database read-only phase failure never commits and one bound owner cannot overlap or retry', async () => {
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const own = host({ async readImportState() { entered(); await barrier; throw Error('native details'); } });
  const first = executePrivateDuplicateDirectoryImport(own.capability);
  await started;
  await assert.rejects(executePrivateDuplicateDirectoryImport(own.capability), failure('outside_scope'));
  release();
  await assert.rejects(first, failure('native_unavailable'));
  await assert.rejects(executePrivateDuplicateDirectoryImport(own.capability), failure('outside_scope'));
  assert.deepEqual(own.calls, ['readImportState']);
  assert.equal(own.auditCount(), 0);
});

test('only an explicit native rollback is a known rollback; ambiguous write outcomes never retry or return a receipt', async () => {
  let getterReads = 0;
  for (const [outcome, reason] of [
    [() => rollback, 'audit_rolled_back'],
    [() => ({ ...rollback, auditedImportCount: 2 }), 'audit_outcome_unknown'],
    [() => ({ ...rollback, outcome: 'outcome_unknown' }), 'audit_outcome_unknown'],
    [() => ({ ...completion, indexRevision: '0'.repeat(64) }), 'audit_outcome_unknown'],
    [() => ({ ...completion, observedSourceCount: 4 }), 'audit_outcome_unknown'],
    [() => ({ ...completion, get outcome() { getterReads += 1; return 'committed'; } }), 'audit_outcome_unknown'],
    [() => { throw Error('native commit diagnostics'); }, 'audit_outcome_unknown'],
  ]) {
    const own = host({ commitDuplicateAudit: outcome });
    await assert.rejects(executePrivateDuplicateDirectoryImport(own.capability), failure(reason));
    await assert.rejects(executePrivateDuplicateDirectoryImport(own.capability), failure('outside_scope'));
    assert.deepEqual(own.calls, [...expectedReads, 'commitDuplicateAudit']);
  }
  assert.equal(getterReads, 0);
});

const selector = ['--json', 'data', 'import'];
const unavailable = 'healthmd: private native Agent Data duplicate import unavailable\n';
const outcomeUnknown = 'healthmd: private native Agent Data duplicate import outcome unknown\n';
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';

function hosted(audit, close) {
  let calls = 0;
  const lease = Object.freeze({ audit, async close(...args) {
    assert.equal(this, lease);
    assert.deepEqual(args, []);
    await close();
  } });
  const value = Object.freeze({
    role: 'private_local_agent_data_duplicate_directory_import',
    async take(...args) {
      assert.equal(this, value);
      assert.deepEqual(args, []);
      assert.equal(++calls, 1);
      return lease;
    },
  });
  return { value, calls: () => calls };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  async function dispatch(argv, capability, isTTY = false, beforeOutput = () => {}) {
    const stdout = [], stderr = [];
    const exit = await run(argv, {
      stdout: { isTTY, write(text) { beforeOutput(); stdout.push(text); } },
      stderr: { write(text) { beforeOutput(); stderr.push(text); } },
    }, capability);
    return { exit, stdout, stderr };
  }

  test(`${run.name} releases the exact duplicate audit only after the native lease closes`, async () => {
    const audit = host();
    let closes = 0;
    const own = hosted(audit.capability, () => {
      assert.deepEqual(audit.calls, [...expectedReads, 'commitDuplicateAudit']);
      closes++;
    });
    const result = await dispatch(selector, { localDuplicateDirectoryImport: own.value }, false,
      () => assert.equal(closes, 1));
    assert.deepEqual(result, { exit: 0, stdout: [fixture.stdout_utf8], stderr: [] });
    assert.equal(own.calls(), 1);
    assert.equal(audit.auditCount(), 1);
    assert.deepEqual(await dispatch(selector, { localDuplicateDirectoryImport: own.value }),
      { exit: 1, stdout: [], stderr: [unavailable] });
    assert.equal(own.calls(), 1);
  });

  test(`${run.name} keeps physical import paths, crossed selectors and missing authority closed`, async () => {
    const audit = host();
    const own = hosted(audit.capability, () => assert.fail('lease must not close before it is taken'));
    const caps = { localDuplicateDirectoryImport: own.value };
    for (const [argv, authority, tty] of [
      [selector, {}], [selector, Object.create(caps)], [selector, caps, true], [selector.slice(1), caps],
      [['--json', 'data', 'ingest'], caps],
    ]) assert.deepEqual(await dispatch(argv, authority, tty),
      { exit: 2, stdout: [nativeWrite.responses[argv.at(-1)].missing], stderr: [] });
    assert.deepEqual(await dispatch([
      ...selector, '--database', '/synthetic/store', '--directory', '/synthetic/exports',
    ], caps), { exit: 2, stdout: [], stderr: [usage] });
    assert.deepEqual(await dispatch(selector, { get localDuplicateDirectoryImport() {
      assert.fail('accessor must not be called'); } }), { exit: 1, stdout: [], stderr: [unavailable] });
    assert.equal(own.calls(), 0);
    assert.deepEqual(audit.calls, []);
  });

  test(`${run.name} suppresses failed native take details and malformed offer accessors`, async () => {
    let takes = 0, getters = 0;
    const audit = host();
    const role = 'private_local_agent_data_duplicate_directory_import';
    for (const take of [
      async () => { takes++; throw Error('/private/native/owner'); },
      async () => {
        takes++;
        return Object.freeze({ audit: audit.capability, get close() { getters++; throw Error('private'); } });
      },
    ]) {
      const value = Object.freeze({ role, take });
      const expected = { exit: 1, stdout: [], stderr: [unavailable] };
      assert.deepEqual(await dispatch(selector, { localDuplicateDirectoryImport: value }), expected);
      assert.deepEqual(await dispatch(selector, { localDuplicateDirectoryImport: value }), expected);
    }
    assert.equal(takes, 2);
    assert.equal(getters, 0);
    assert.deepEqual(audit.calls, []);
  });

  test(`${run.name} returns only a private proved-abort or unknown settlement after close`, async () => {
    for (const [settle, closeFails, diagnostic] of [
      [rollback, false, 'audit_rolled_back\n'], [completion, true, outcomeUnknown],
      [{ ...completion, outcome: 'pending' }, false, outcomeUnknown],
    ]) {
      const audit = host({ commitDuplicateAudit() { return settle; } });
      let closes = 0;
      const own = hosted(audit.capability, () => {
        closes++;
        if (closeFails) throw Error('unverified native exit');
      });
      const result = await dispatch(selector, { localDuplicateDirectoryImport: own.value }, false,
        () => assert.equal(closes, 1));
      assert.deepEqual(result, { exit: 1, stdout: [], stderr: [diagnostic] });
      assert.deepEqual(audit.calls, [...expectedReads, 'commitDuplicateAudit']);
      assert.equal(own.calls(), 1);
    }
  });
}
