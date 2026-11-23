import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import nativeWrite from './fixtures/desktop-agent-data-write-native-rust-v1.json' with { type: 'json' };

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = await readFile(new URL('./fixtures/agent-data-excluded-only-closed-output-retry-native-v1.json', import.meta.url));
assert.equal(sha(raw), '07ea9ad0f4e0f871c71d89eacca7fe0369256291447adf81d161510ded1465d7');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, 'fd566ff98f09e4a881792391e94dcd7158d1183a0a797ab1a4a0b1a5a808fdcb');
assert.equal(fixture.cases.length, 2);
const [a, b] = fixture.cases;
assert.notEqual(a.store_id, b.store_id);
assert.notEqual(a.index_revision, b.index_revision);
for (const item of fixture.cases) {
  assert.equal(Buffer.byteLength(item.stdout_utf8), 467);
  assert.equal(sha(item.stdout_utf8), item.stdout_sha256);
  assert.equal(item.closed_output.indexRevision, item.retry.indexRevision);
}

const role = 'private_local_agent_data_excluded_only_directory_import_retry';
const outcome = 'completed_excluded_only_retry_after_closed_output';
const blocked = { stdout: '', stderr: 'healthmd: private native Agent Data first directory import unavailable\n', exitCode: 1 };
const missingArguments = { stdout: nativeWrite.responses.import.missing, stderr: '', exitCode: 2 };
const argv = ['--json', 'data', 'import'];
const sources = Object.freeze([Object.freeze({ ordinal: 0, kind: 'excluded_unsupported', artifactId: null })]);
const attestation = row => ({ outcome, storeId: row.store_id, indexRevision: row.index_revision,
  initialIndexRevision: row.initial_index_revision, auditedImportCount: row.audited_import_count,
  closedOutput: Object.freeze({ ...row.closed_output }), retry: Object.freeze({ ...row.retry }) });
const port = (row, callback, overrides = {}) => Object.freeze({ role, ...attestation(row), takeTerminalReceipt: callback, ...overrides });
const terminal = (row, overrides = {}) => Object.freeze({ version: 1, ...attestation(row),
  sourceObservations: sources, report: Object.freeze(JSON.parse(row.stdout_utf8)), ...overrides });

async function invoke(run, capabilities, args = argv, tty = false) {
  let stdout = '', stderr = '';
  const exitCode = await run(args, { stdout: { isTTY: tty, write(text) { stdout += text; } },
    stderr: { write(text) { stderr += text; } } }, capabilities);
  return { stdout, stderr, exitCode };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} projects both measured excluded-only retries once after terminal settlement`, async () => {
    for (const row of fixture.cases) {
      let calls = 0, release, output = '';
      const settlement = new Promise(resolve => { release = resolve; });
      const owner = port(row, function (...args) {
        calls++;
        assert.equal(this, owner);
        assert.deepEqual(args, []);
        return settlement;
      });
      const caps = { localExcludedOnlyDirectoryRetry: owner };
      const held = run(argv, { stdout: { write(text) { output += text; } }, stderr: { write: assert.fail } }, caps);
      assert.equal(calls, 1);
      assert.equal(output, '');
      assert.deepEqual(await invoke(run, caps), blocked);
      release(terminal(row));
      assert.equal(await held, 0);
      assert.equal(output, row.stdout_utf8);
      assert.deepEqual(await invoke(run, caps), blocked);
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} requires exact settled same-store audit attestations before dispatch`, async () => {
    let calls = 0, getters = 0;
    const take = async () => { calls++; return terminal(a); };
    const good = port(a, take);
    const lfStore = a.store_id + '\n';
    const lfRevision = a.index_revision + '\n';
    const bad = [
      { ...good }, port(a, take, { role: 'private_local_agent_data_excluded_only_directory_import' }),
      port(a, take, { role: 'private_local_agent_data_invalid_only_directory_import_retry' }),
      port(a, take, { outcome: 'completed_excluded_only_first_import' }),
      port(a, take, { auditedImportCount: 1 }), port(a, take, { initialIndexRevision: b.index_revision }),
      port(a, take, { storeId: lfStore, closedOutput: Object.freeze({ ...good.closedOutput, storeId: lfStore }),
        retry: Object.freeze({ ...good.retry, storeId: lfStore }) }),
      port(a, take, { indexRevision: lfRevision, initialIndexRevision: lfRevision,
        closedOutput: Object.freeze({ ...good.closedOutput, indexRevision: lfRevision }),
        retry: Object.freeze({ ...good.retry, indexRevision: lfRevision }) }),
      port(a, take, { closedOutput: undefined }), port(a, take, { closedOutput: { ...good.closedOutput } }),
      port(a, take, { closedOutput: Object.freeze({ ...good.closedOutput, indexRevision: b.index_revision }) }),
      port(a, take, { closedOutput: Object.freeze({ ...good.closedOutput, deliveredStdoutBytes: 467 }) }),
      port(a, take, { closedOutput: Object.freeze({ ...good.closedOutput, exitCode: 0 }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, storeId: b.store_id }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, importId: 1 }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, finished: false }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, importedCount: 1 }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, scannedFileCount: 1, invalidCount: 1 }) }),
      port(a, take, { retry: Object.freeze({ ...good.retry, get invalidCount() { getters++; return 1; } }) }),
      Object.freeze({ ...good, get takeTerminalReceipt() { getters++; return take; } }),
      port(a, take, { takeTerminalReceipt: null }),
    ];
    for (const value of bad) assert.deepEqual(await invoke(run, { localExcludedOnlyDirectoryRetry: value }), blocked);
    assert.deepEqual(await invoke(run, { localFirstDirectoryImport: good }), blocked);
    assert.deepEqual(await invoke(run, { localInvalidOnlyDirectoryRetry: good }), blocked);
    assert.deepEqual(await invoke(run, { localExcludedOnlyDirectoryRetry: good, localInvalidOnlyDirectoryRetry: good }), blocked);
    for (const other of ['localFirstDirectoryImport', 'localDuplicateDirectoryImport', 'localInvalidOnlyDirectoryRetry']) {
      const caps = { localExcludedOnlyDirectoryRetry: good, get [other]() { getters++; return good; } };
      assert.deepEqual(await invoke(run, caps), blocked);
    }
    const accessor = { get localExcludedOnlyDirectoryRetry() { getters++; return good; } };
    assert.deepEqual(await invoke(run, accessor), blocked);
    for (const [args, tty] of [[[...argv, '--directory', 'owned'], false], [argv, true], [['data', 'import'], false]]) {
      assert.deepEqual(await invoke(run, accessor, args, tty), await invoke(run, {}, args, tty));
    }
    assert.deepEqual(await invoke(run, {}), missingArguments);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} refuses altered terminal facts and consumes no second callback`, async () => {
    let calls = 0, getters = 0;
    const result = terminal(a);
    const values = [terminal(b), terminal(a, { version: 2 }), terminal(a, { auditedImportCount: 1 }),
      terminal(a, { outcome: 'completed_invalid_only_retry_after_closed_output' }),
      terminal(a, { initialIndexRevision: b.index_revision }),
      terminal(a, { closedOutput: Object.freeze({ ...result.closedOutput, invalidCount: 1 }) }),
      terminal(a, { retry: Object.freeze({ ...result.retry, indexRevision: b.index_revision }) }),
      terminal(a, { retry: Object.freeze({ ...result.retry, duplicateCount: 1 }) }),
      terminal(a, { sourceObservations: Object.freeze([Object.freeze({ ...sources[0], kind: 'invalid' })]) }),
      terminal(a, { report: Object.freeze({ ...result.report, record_count: 1 }) }),
      terminal(a, { report: Object.freeze({ ...result.report, get invalid_file_count() { getters++; return 1; } }) })];
    const replies = [...values.map(value => async () => value), async () => { throw Error('private provider refusal'); },
      () => ({ get then() { getters++; return () => {}; } })];
    for (const reply of replies) {
      const caps = { localExcludedOnlyDirectoryRetry: port(a, () => { calls++; return reply(); }) };
      assert.deepEqual(await invoke(run, caps), blocked);
      assert.deepEqual(await invoke(run, caps), blocked);
    }
    assert.equal(calls, replies.length);
    assert.equal(getters, 0);
  });
}
