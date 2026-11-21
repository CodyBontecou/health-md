import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runDesktopCli } from '../dist/desktop/host.js';
import { runClosedDesktopCli } from '../dist/desktop/closed-host.js';

const immutable = name => JSON.parse(readFileSync(new URL('fixtures/' + name, import.meta.url)));
const status = immutable('legacy-v1-failed-status-rust-v1.json').case;
const record = immutable('legacy-v1-failed-job-record-v1.json');
const id = status.argv[3];
const crossed = '11111111-1111-4111-8111-111111111111';
const refused = 'healthmd: private failed job status unavailable\n';
const usage = 'Usage: healthmd-js-preview --json mcp schema [--data] [tool]\n';
const native = Object.freeze({
  version: 1, state: 'failed', jobId: id, sessionId: record.sessionID,
  createdAt: record.createdAt, updatedAt: record.updatedAt, expiresAt: record.expiresAt,
  committedBytes: '0', committedPartitions: '0', processedDays: '0', totalDays: null,
});

function scope(reply, selected = id) {
  let calls = 0;
  return {
    get calls() { return calls; },
    fixture: Object.freeze({ role: 'private_failed_v1_job_status', jobId: selected,
      async loadFailedV1JobStatus(...args) { assert.deepEqual(args, []); calls++; return reply; } }),
  };
}

async function execute(run, argv, capabilities, terminal = false) {
  const stdout = [], stderr = [];
  const exit = await run(argv, {
    stdout: { isTTY: terminal, write(text) { stdout.push(text); } },
    stderr: { write(text) { stderr.push(text); } },
  }, capabilities);
  return { exit, stdout, stderr };
}

for (const run of [runDesktopCli, runClosedDesktopCli]) {
  test(`${run.name} writes the exact incumbent failed v1 job status after one native read`, async () => {
    const h = scope(native);
    assert.deepEqual(await execute(run, status.argv, { failedV1JobStatus: h.fixture }),
      { exit: 0, stdout: [status.stdout_utf8], stderr: [] });
    assert.equal(h.calls, 1);
  });

  test(`${run.name} leaves standalone and other command scopes closed`, async () => {
    const h = scope(native);
    const caps = { failedV1JobStatus: h.fixture };
    for (const [args, authority, tty] of [
      [status.argv, {}], [status.argv, Object.create(caps)], [status.argv, caps, true],
      [['status', '--job', id], caps], [['--json', 'status'], caps], [['--json', 'resume', id], caps],
    ]) {
      assert.deepEqual(await execute(run, args, authority, tty), { exit: 2, stdout: [], stderr: [usage] });
    }
    assert.equal(h.calls, 0);
  });

  test(`${run.name} rejects a mismatched invocation or own-data marker before native read`, async () => {
    const h = scope(native);
    const error = { exit: 1, stdout: [], stderr: [refused] };
    assert.deepEqual(await execute(run, [...status.argv.slice(0, 3), crossed], { failedV1JobStatus: h.fixture }), error);
    assert.deepEqual(await execute(run, status.argv, {
      get failedV1JobStatus() { assert.fail('unexpected getter'); },
    }), error);
    assert.deepEqual(await execute(run, status.argv, {
      failedV1JobStatus: Object.freeze({
        role: 'private_failed_v1_job_status', jobId: id,
        get loadFailedV1JobStatus() { assert.fail('unexpected getter'); },
      }),
    }), error);
    assert.equal(h.calls, 0);
  });

  test(`${run.name} refuses native read failure and a mismatched native reply`, async () => {
    for (const result of [undefined, { ...native, jobId: crossed }]) {
      const h = scope(result);
      assert.deepEqual(await execute(run, status.argv, { failedV1JobStatus: h.fixture }),
        { exit: 1, stdout: [], stderr: [refused] });
      assert.equal(h.calls, 1);
    }
  });
}
