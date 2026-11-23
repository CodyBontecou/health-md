import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';
import nativeWrite from './fixtures/desktop-agent-data-write-native-rust-v1.json' with { type: 'json' };

const role = 'private_local_agent_data_first_directory_import';
const argv = ['--json', 'data', 'import'];
const blocked = { stdout: '', stderr: 'healthmd: private native Agent Data first directory import unavailable\n', exitCode: 1 };
const missingArguments = { stdout: nativeWrite.responses.import.missing, stderr: '', exitCode: 2 };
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
    assert.deepEqual(await invoke(run, argv, {}), missingArguments);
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

// These IDs and output hashes come from the two independent interrupted native runs.
const retryRole = 'private_local_agent_data_directory_import_retry';
const interrupted = [
  {
    store_id: 'dea34b05108c44598f7825cc306bad6f',
    interrupted_index_revision: '5d6af81928536e24d2d32d86fa3ea3694bff840ae51cb6ffe8cc5893687994d4',
    index_revision: '263a351532292e10a9d11689cb57a387b48c342898dd809bd63e02d3f5aaaf29',
    stdout_sha256: '3d2ebe7db4dc66181dc6a9343427a1110a031ffc591f2dbf1c804cf9919096e1',
  },
  {
    store_id: 'ac8d9d84d36648bf926f8c3ab82a4ea1',
    interrupted_index_revision: 'a316617d0341473e162731f1420602f161717641d4583f95a058108980353afd',
    index_revision: '4a550d51d2fc570c16283460308f898527b792e330b80365112944ab397d1882',
    stdout_sha256: '34dd593e0a1a3253bccbcea9f31b0cf239dcd34b4e80f2c7f432bd4fc5a24760',
  },
];
assert.ok(interrupted.every(row => row.interrupted_index_revision !== row.index_revision));

function retryStdout(origin) {
  const raw = a.stdout_utf8.replace('"duplicate_artifact_count": 0', '"duplicate_artifact_count": 1')
    .replace('"imported_artifact_count": 5', '"imported_artifact_count": 4')
    .replace(a.index_revision, origin.index_revision);
  assert.equal(Buffer.byteLength(raw), 467);
  assert.equal(sha(raw), origin.stdout_sha256);
  return raw;
}

function retryTerminal(origin, patch = {}) {
  return terminal({ ...origin, stdout_utf8: retryStdout(origin) }, {
    outcome: 'completed_retry_after_interruption',
    interruptedIndexRevision: origin.interrupted_index_revision,
    abandonedAuditCount: 1,
    auditedImportCount: 2,
    firstCommittedArtifactId: fixture.source_observations[0].artifactId,
    ...patch,
  });
}

function retryBinding(origin, callback, patch = {}) {
  return binding(origin, callback, {
    role: retryRole, interruptedIndexRevision: origin.interrupted_index_revision, ...patch,
  });
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} writes each exact native restart receipt once after settlement`, async () => {
    for (const origin of interrupted) {
      let stdout = '', stderr = '', calls = 0, settle;
      const pending = new Promise(resolve => { settle = resolve; });
      const value = retryBinding(origin, function (...args) {
        assert.equal(this, value);
        assert.deepEqual(args, []);
        calls++;
        return pending;
      });
      const caps = { localFirstDirectoryImport: value };
      const accepted = run(argv, {
        stdout: { write(text) { stdout += text; } },
        stderr: { write(text) { stderr += text; } },
      }, caps);
      assert.equal(calls, 1);
      assert.equal(stdout, '');
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      settle(retryTerminal(origin));
      assert.equal(await accepted, 0);
      assert.equal(stdout, retryStdout(origin));
      assert.equal(stderr, '');
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} refuses retry offer lookalikes without invoking role or callback getters`, async () => {
    let invoked = 0, getters = 0;
    const [origin] = interrupted;
    const read = async () => { invoked++; return retryTerminal(origin); };
    const valid = retryBinding(origin, read);
    for (const value of [
      retryBinding(origin, read, { role }),
      Object.freeze({ ...valid, get role() { getters++; return retryRole; } }),
      Object.freeze({ ...valid, get takeTerminalReceipt() { getters++; return read; } }),
      Object.freeze({ ...valid, get interruptedIndexRevision() { getters++; return origin.interrupted_index_revision; } }),
      retryBinding(origin, read, { interruptedIndexRevision: origin.index_revision }),
      retryBinding(origin, read, { interruptedIndexRevision: 'A'.repeat(64) }),
      retryBinding(origin, read, { interruptedIndexRevision: undefined }),
      retryBinding(origin, read, { path: 'private boundary' }),
      binding(origin, read, { role: retryRole }),
    ]) {
      assert.deepEqual(await invoke(run, argv, { localFirstDirectoryImport: value }), blocked);
    }
    assert.deepEqual(await invoke(run, argv, {
      localFirstDirectoryImport: valid,
      get localDuplicateDirectoryImport() { getters++; return {}; },
    }), blocked);
    for (const [selector, tty] of [
      [['--json', 'data', 'ingest'], false], [[...argv, '--directory', 'owned'], false],
      [argv, true], [['data', 'import'], false],
    ]) {
      const caps = { get localFirstDirectoryImport() { getters++; return valid; } };
      assert.deepEqual(await invoke(run, selector, caps, tty), await invoke(run, selector, {}, tty));
    }
    assert.equal(invoked, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} does not publish or re-read crossing and unproved native retry results`, async () => {
    let calls = 0, getters = 0;
    const [origin, other] = interrupted;
    const good = retryTerminal(origin);
    const ownerReport = good.report;
    const reversed = Object.freeze([...good.sourceObservations].reverse());
    const callbacks = [
      async () => terminal(a),
      async () => retryTerminal(other),
      async () => retryTerminal(origin, { interruptedIndexRevision: other.interrupted_index_revision }),
      async () => retryTerminal(origin, { indexRevision: other.index_revision }),
      async () => retryTerminal(origin, { firstCommittedArtifactId: fixture.source_observations[1].artifactId }),
      async () => retryTerminal(origin, { abandonedAuditCount: 0 }),
      async () => retryTerminal(origin, { auditedImportCount: 1 }),
      async () => retryTerminal(origin, { outcome: 'unknown' }),
      async () => retryTerminal(origin, { sourceObservations: reversed }),
      async () => retryTerminal(origin, { report: Object.freeze({ ...ownerReport, imported_artifact_count: 5 }) }),
      async () => Object.freeze({ ...good, get abandonedAuditCount() { getters++; return 1; } }),
      async () => ({ ...good }),
      async () => { throw Error('private timeout or EOF'); },
    ];
    for (const read of callbacks) {
      const value = retryBinding(origin, () => { calls++; return read(); });
      const caps = { localFirstDirectoryImport: value };
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.deepEqual(await invoke(run, argv, caps), blocked);
    }
    assert.deepEqual(await invoke(run, argv, {
      localFirstDirectoryImport: binding(origin, async () => retryTerminal(origin)),
    }), blocked);
    assert.equal(calls, callbacks.length);
    assert.equal(getters, 0);
  });
}

// Independently captured first-audit CLI wires from the two invalid-only native stores.
const invalidOnlyRole = 'private_local_agent_data_invalid_only_directory_import';
const invalidOnlyOrigins = [
  {
    store_id: '3c95aa7ee7764cdb81ed8799016cfb73',
    index_revision: 'f9dfdff6c1953171f4eaef57badf06c5cbcc669e35d72dbd2431e508b6349273',
    stdout_sha256: '79283cd0cf4d231c3ff74137e19e73f0539e8d9415cd9e57a5040f879315a4e3',
  },
  {
    store_id: 'd8e91331d4ac4765b65f492b1327cab2',
    index_revision: 'b5d38816e2cb4015f858e6af9d78684559e9e1cdeb05aa66a86842547569224f',
    stdout_sha256: '6902e78e0cd00da0989784926c851c6a24e6f8cdaf7b049af1c73d74af925e4d',
  },
];

function invalidOnlyStdout(origin) {
  const raw = a.stdout_utf8.replace('"artifact_count": 5', '"artifact_count": 0')
    .replace('"imported_artifact_count": 5', '"imported_artifact_count": 0')
    .replace('"record_count": 8', '"record_count": 0')
    .replace('"scanned_file_count": 6', '"scanned_file_count": 1')
    .replace(a.index_revision, origin.index_revision);
  assert.equal(Buffer.byteLength(raw), 467);
  assert.equal(sha(raw), origin.stdout_sha256);
  return raw;
}

const invalidOnlySources = Object.freeze([
  Object.freeze({ ordinal: 0, kind: 'invalid', artifactId: null }),
  Object.freeze({ ordinal: 1, kind: 'excluded_unsupported', artifactId: null }),
]);

function invalidOnlyTerminal(origin, patch = {}) {
  return terminal({ ...origin, stdout_utf8: invalidOnlyStdout(origin) }, {
    outcome: 'completed_invalid_only_first_import',
    initialIndexRevision: origin.index_revision,
    sourceObservations: invalidOnlySources,
    ...patch,
  });
}

function invalidOnlyBinding(origin, callback, patch = {}) {
  return binding(origin, callback, {
    role: invalidOnlyRole, initialIndexRevision: origin.index_revision, ...patch,
  });
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} projects only a settled invalid-only first audit with the unchanged native seed`, async () => {
    for (const origin of invalidOnlyOrigins) {
      let stdout = '', stderr = '', calls = 0, settle;
      const pending = new Promise(resolve => { settle = resolve; });
      const value = invalidOnlyBinding(origin, function (...args) {
        assert.equal(this, value);
        assert.deepEqual(args, []);
        calls++;
        return pending;
      });
      const caps = { localFirstDirectoryImport: value };
      const waiting = run(argv, {
        stdout: { write(text) { stdout += text; } },
        stderr: { write(text) { stderr += text; } },
      }, caps);
      assert.equal(calls, 1);
      assert.equal(stdout, '');
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      settle(invalidOnlyTerminal(origin));
      assert.equal(await waiting, 0);
      assert.equal(stdout, invalidOnlyStdout(origin));
      assert.equal(stderr, '');
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.equal(calls, 1);
    }
  });

  test(`${run.name} refuses changed, crossed or unowned invalid-only admissions before dispatch`, async () => {
    let calls = 0, getters = 0;
    const [origin, other] = invalidOnlyOrigins;
    const read = async () => { calls++; return invalidOnlyTerminal(origin); };
    const value = invalidOnlyBinding(origin, read);
    const offers = [
      invalidOnlyBinding(origin, read, { initialIndexRevision: other.index_revision }),
      invalidOnlyBinding(origin, read, { initialIndexRevision: undefined }),
      invalidOnlyBinding(origin, read, { role: retryRole }),
      invalidOnlyBinding(origin, read, { role }),
      invalidOnlyBinding(origin, read, { path: 'private boundary' }),
      Object.freeze({ ...value, get role() { getters++; return invalidOnlyRole; } }),
      Object.freeze({ ...value, get initialIndexRevision() { getters++; return origin.index_revision; } }),
      Object.freeze({ ...value, get takeTerminalReceipt() { getters++; return read; } }),
    ];
    for (const offer of offers) {
      assert.deepEqual(await invoke(run, argv, { localFirstDirectoryImport: offer }), blocked);
    }
    assert.deepEqual(await invoke(run, argv, {
      localFirstDirectoryImport: value,
      get localDuplicateDirectoryImport() { getters++; return {}; },
    }), blocked);
    for (const [selector, tty] of [
      [['--json', 'data', 'ingest'], false],
      [[...argv, '--directory', 'owned'], false],
      [argv, true],
      [['data', 'import'], false],
    ]) {
      const caps = { get localFirstDirectoryImport() { getters++; return value; } };
      assert.deepEqual(await invoke(run, selector, caps, tty), await invoke(run, selector, {}, tty));
    }
    assert.deepEqual(await invoke(run, argv, {}), missingArguments);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} withholds retry, excluded-only and unproved terminal receipts`, async () => {
    let calls = 0, getters = 0;
    const [origin, other] = invalidOnlyOrigins;
    const exact = invalidOnlyTerminal(origin);
    for (const make of [
      () => terminal(a),
      () => retryTerminal(interrupted[0]),
      () => invalidOnlyTerminal(other),
      () => invalidOnlyTerminal(origin, { auditedImportCount: 2 }),
      () => invalidOnlyTerminal(origin, { initialIndexRevision: other.index_revision }),
      () => invalidOnlyTerminal(origin, { indexRevision: other.index_revision }),
      () => invalidOnlyTerminal(origin, { sourceObservations: Object.freeze([invalidOnlySources[1]]) }),
      () => invalidOnlyTerminal(origin, { sourceObservations: Object.freeze([...invalidOnlySources].reverse()) }),
      () => invalidOnlyTerminal(origin, { report: Object.freeze({ ...exact.report, invalid_file_count: 0 }) }),
      () => invalidOnlyTerminal(origin, { report: Object.freeze({ ...exact.report, artifact_count: 1 }) }),
      () => Object.freeze({ ...exact, get initialIndexRevision() { getters++; return origin.index_revision; } }),
      () => { throw Error('private EOF'); },
    ]) {
      const value = invalidOnlyBinding(origin, async () => { calls++; return make(); });
      const caps = { localFirstDirectoryImport: value };
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.deepEqual(await invoke(run, argv, caps), blocked);
    }
    assert.deepEqual(await invoke(run, argv, {
      localFirstDirectoryImport: binding(origin, async () => invalidOnlyTerminal(origin)),
    }), blocked);
    assert.equal(calls, 12);
    assert.equal(getters, 0);
  });
}

const excludedOnlyRole = 'private_local_agent_data_excluded_only_directory_import';
const excludedOnly = JSON.parse(await readFile(new URL('./fixtures/agent-data-excluded-only-first-native-v1.json', import.meta.url)));
assert.equal(excludedOnly.native_receipt_sha256, 'b99f45578d1bccab9318e0add9c20ca8e8c896ff2890ff32b020dcdd3f275df3');
assert.equal(Buffer.byteLength(excludedOnly.stdout_utf8), 467);
assert.equal(sha(excludedOnly.stdout_utf8), excludedOnly.stdout_sha256);
assert.equal(excludedOnly.stdout_sha256, '12e305e93fd235369a54f3f0d29eecd3906a4d3521fcc148c5473a91f05c68c5');

function excludedOnlyTerminal(patch = {}) {
  return Object.freeze({
    version: 1, outcome: 'completed_excluded_only_first_import',
    storeId: excludedOnly.store_id, indexRevision: excludedOnly.index_revision,
    initialIndexRevision: excludedOnly.index_revision, auditedImportCount: 1,
    sourceObservations: Object.freeze(excludedOnly.source_observations.map(row => Object.freeze({ ...row }))),
    report: Object.freeze(JSON.parse(excludedOnly.stdout_utf8)),
    ...patch,
  });
}

function excludedOnlyBinding(callback, patch = {}) {
  return binding(excludedOnly, callback, { role: excludedOnlyRole, initialIndexRevision: excludedOnly.index_revision, ...patch });
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} projects the exact native zero-scan audit only after settlement`, async () => {
    let calls = 0, stdout = '', stderr = '', finish;
    const settled = new Promise(resolve => { finish = resolve; });
    const value = excludedOnlyBinding(function (...args) {
      assert.equal(this, value);
      assert.deepEqual(args, []);
      calls++;
      return settled;
    });
    const caps = { localFirstDirectoryImport: value };
    const waiting = run(argv, {
      stdout: { write(text) { stdout += text; } }, stderr: { write(text) { stderr += text; } },
    }, caps);
    assert.equal(calls, 1);
    assert.equal(stdout, '');
    assert.deepEqual(await invoke(run, argv, caps), blocked);
    finish(excludedOnlyTerminal());
    assert.equal(await waiting, 0);
    assert.equal(stdout, excludedOnly.stdout_utf8);
    assert.equal(stderr, '');
    assert.deepEqual(await invoke(run, argv, caps), blocked);
    assert.equal(calls, 1);
  });

  test(`${run.name} refuses crossed or malformed zero-scan offers before dispatch`, async () => {
    let calls = 0, getters = 0;
    const read = async () => { calls++; return excludedOnlyTerminal(); };
    const crossedRevision = excludedOnly.index_revision + '\n';
    for (const value of [
      excludedOnlyBinding(read, { initialIndexRevision: a.index_revision }),
      excludedOnlyBinding(read, { initialIndexRevision: crossedRevision, indexRevision: crossedRevision }),
      excludedOnlyBinding(read, { storeId: excludedOnly.store_id + '\n' }),
      excludedOnlyBinding(read, { role: retryRole }),
      Object.freeze({ ...excludedOnlyBinding(read), get role() { getters++; return excludedOnlyRole; } }),
    ]) {
      assert.deepEqual(await invoke(run, argv, { localFirstDirectoryImport: value }), blocked);
    }
    const caps = { localFirstDirectoryImport: excludedOnlyBinding(read), get localInvalidOnlyDirectoryRetry() { getters++; return {}; } };
    assert.deepEqual(await invoke(run, argv, caps), blocked);
    assert.deepEqual(await invoke(run, argv, {}), missingArguments);
    assert.equal(calls, 0);
    assert.equal(getters, 0);
  });

  test(`${run.name} withholds crossed or incomplete zero-scan outcomes and never retries`, async () => {
    let calls = 0;
    const exact = excludedOnlyTerminal();
    const source = exact.sourceObservations[0];
    const replies = [
      excludedOnlyTerminal({ auditedImportCount: 2 }),
      excludedOnlyTerminal({ initialIndexRevision: a.index_revision }),
      excludedOnlyTerminal({ storeId: a.store_id }),
      excludedOnlyTerminal({ sourceObservations: Object.freeze([Object.freeze({ ...source, ordinal: 1 })]) }),
      excludedOnlyTerminal({ sourceObservations: invalidOnlySources }),
      excludedOnlyTerminal({ report: Object.freeze({ ...exact.report, scanned_file_count: 1 }) }),
      excludedOnlyTerminal({ report: Object.freeze({ ...exact.report, invalid_file_count: 1 }) }),
      excludedOnlyTerminal({ outcome: 'completed_invalid_only_first_import' }),
      excludedOnlyTerminal({ version: 2 }),
    ];
    for (const reply of replies) {
      const caps = { localFirstDirectoryImport: excludedOnlyBinding(async () => { calls++; return reply; }) };
      assert.deepEqual(await invoke(run, argv, caps), blocked);
      assert.deepEqual(await invoke(run, argv, caps), blocked);
    }
    assert.equal(calls, replies.length);
  });
}
