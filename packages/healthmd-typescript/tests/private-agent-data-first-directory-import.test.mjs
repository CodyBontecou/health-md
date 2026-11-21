import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const role = 'private_local_agent_data_first_directory_import';
const argv = ['--json', 'data', 'import'];
const blocked = { stdout: '', stderr: 'healthmd: private native Agent Data first directory import unavailable\n', exitCode: 1 };
const fallback = { stdout: '', stderr: 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n', exitCode: 2 };
const fixture = JSON.parse(await readFile(new URL('./fixtures/agent-data-first-directory-native-v1.json', import.meta.url)));
const [a, b] = fixture.cohorts;
const sha = text => createHash('sha256').update(text).digest('hex');
assert.equal(fixture.ordinary_native_receipt_sha256, 'd5f31120f99e2516de2d9b494b1ba1973946059d459719933af294455de8c80e');
for (const origin of fixture.cohorts) {
  assert.equal(Buffer.byteLength(origin.stdout_utf8), 467);
  assert.equal(sha(origin.stdout_utf8), origin.stdout_sha256);
  assert.equal(JSON.parse(origin.stdout_utf8).index_revision, origin.index_revision);
}
assert.notEqual(a.store_id, b.store_id);
assert.notEqual(a.index_revision, b.index_revision);

function terminal(origin, patch = {}) {
  return Object.freeze({
    version: 1, outcome: 'completed_first_import',
    storeId: origin.store_id, indexRevision: origin.index_revision, auditedImportCount: 1,
    sourceObservations: Object.freeze(fixture.source_observations.map(row => Object.freeze({ ...row }))),
    report: Object.freeze(JSON.parse(origin.stdout_utf8)),
    ...patch,
  });
}
function binding(origin, callback, patch = {}) {
  return Object.freeze({ role, storeId: origin.store_id, indexRevision: origin.index_revision,
    takeTerminalReceipt: callback, ...patch });
}
async function invoke(run, selector, capabilities, tty = false) {
  let stdout = '', stderr = '';
  const exitCode = await run(selector, {
    stdout: { isTTY: tty, write(value) { stdout += value; } },
    stderr: { write(value) { stderr += value; } },
  }, capabilities);
  return { stdout, stderr, exitCode };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} writes each exact native first-import receipt after one settled result`, async () => {
    for (const origin of fixture.cohorts) {
      let calls = 0;
      const value = binding(origin, async function (...args) {
        assert.equal(this, value);
        assert.deepEqual(args, []);
        calls++;
        return terminal(origin);
      });
      const caps = { localFirstDirectoryImport: value };
      assert.deepEqual(await invoke(run, argv, caps), { stdout: origin.stdout_utf8, stderr: '', exitCode: 0 });
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} refuses ambiguous or crossed authority before any dispatch`, async () => {
    let calls = 0, getters = 0;
    const value = binding(a, async () => { calls++; return terminal(a); });
    const duplicate = Object.freeze({ take() { calls++; throw Error('duplicate'); } });
    for (const caps of [
      { localFirstDirectoryImport: value, localDuplicateDirectoryImport: duplicate },
      { localFirstDirectoryImport: value, get localDuplicateDirectoryImport() { getters++; return duplicate; } },
      { get localFirstDirectoryImport() { getters++; return value; } },
      { localFirstDirectoryImport: { ...value } },
      { localFirstDirectoryImport: binding(a, value.takeTerminalReceipt, { role: 'private_local_agent_data_duplicate_directory_import' }) },
      { localFirstDirectoryImport: binding(a, value.takeTerminalReceipt, { path: 'private fixture' }) },
    ]) {
      assert.deepEqual(await invoke(run, argv, caps), blocked);
    }
    for (const [selector, tty] of [
      [['--json', 'data', 'ingest'], false], [[...argv, '--directory', 'owned'], false],
      [argv, true], [['data', 'import'], false],
    ]) {
      const caps = { get localFirstDirectoryImport() { getters++; return value; } };
      assert.deepEqual(await invoke(run, selector, caps, tty), await invoke(run, selector, {}, tty));
    }
    assert.deepEqual(await invoke(run, argv, {}), fallback);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} withholds unproved, crossed and malformed terminal results without retry`, async () => {
    let calls = 0, getters = 0;
    const original = terminal(a);
    const reordered = [...original.sourceObservations];
    [reordered[0], reordered[1]] = [reordered[1], reordered[0]];
    const incompatible = [...original.sourceObservations];
    incompatible[4] = Object.freeze({ ...incompatible[4], kind: 'invalid' });
    const thenable = { get then() { getters++; throw Error('private getter'); } };
    const cases = [
      () => terminal(b),
      () => terminal(a, { outcome: 'unknown' }),
      () => terminal(a, { indexRevision: b.index_revision }),
      () => terminal(a, { auditedImportCount: 2 }),
      () => terminal(a, { sourceObservations: Object.freeze(reordered) }),
      () => terminal(a, { sourceObservations: Object.freeze(incompatible) }),
      () => terminal(a, { report: Object.freeze({ ...original.report, imported_artifact_count: 0 }) }),
      () => terminal(a, { report: Object.freeze({ ...original.report, index_revision: b.index_revision }) }),
      () => terminal(a, { report: Object.freeze({ ...original.report, get scanned_file_count() { getters++; return 6; } }) }),
    ];
    const replies = [
      ...cases.map(makeResult => async () => makeResult()),
      () => thenable,
      async () => { throw Error('private timeout'); },
    ];
    for (const read of replies) {
      const value = binding(a, () => { calls++; return read(); });
      const caps = { localFirstDirectoryImport: value };
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.deepEqual(await invoke(run, argv, caps), blocked);
    }
    assert.equal(calls, replies.length);
    assert.equal(getters, 0);
  });

  test(`${run.name} holds stdout while the one native result is pending`, async () => {
    let writes = 0, calls = 0, finish;
    const unsettled = new Promise(resolve => { finish = resolve; });
    const value = binding(a, () => { calls++; return unsettled; });
    const output = { stdout: { write(text) { writes++; assert.equal(text, a.stdout_utf8); } },
      stderr: { write(text) { assert.equal(text, blocked.stderr); } } };
    const caps = { localFirstDirectoryImport: value };
    const waiting = run(argv, output, caps);
    assert.equal(calls, 1);
    assert.equal(writes, 0);
    assert.equal(await run(argv, output, caps), 1);
    assert.equal(writes, 0);
    finish(terminal(a));
    assert.equal(await waiting, 0);
    assert.equal(writes, 1);
    assert.equal(calls, 1);
  });
}
