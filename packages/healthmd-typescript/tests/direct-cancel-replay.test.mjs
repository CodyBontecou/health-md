import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dist = process.env.HEALTHMD_CANCEL_REPLAY_TEST_DIST ?? fileURLToPath(new URL('../dist/', import.meta.url));
const runner = `${dist}/desktop/internal/private-agent-data-runner.mjs`;
const ids = { 1: '01234567-89ab-4cde-8012-3456789ac002', 2: '01234567-89ab-4cde-8012-3456789abcee' };
// Compare raw output against the retained native installed CLI transcripts.
const pending = [1, 474, '9caba72238279fc4fcc22e1be4814449a40271146599a245cdaeab4ccdc1fffe'];
const v1Cancelled = [0, 80, '19d301f848ee3f246d3b4d007abf6b96b6efa0cee12d7ab6695a78b310c0b524'];
const expected = {
  1: { cancellation_pending: pending, acknowledged: v1Cancelled, terminal_replay: v1Cancelled },
  2: {
    cancellation_pending: pending,
    acknowledged: [0, 112, 'e6c1a1dd73fe0a2860fed28b519589b3633164d1f5dfc4a829993b59d040a5ff'],
    terminal_replay: [0, 113, 'e4237156930e9932aeb4a49918b63f7c493b1fa13804e4c06c77848c78a7c18f'],
  },
};

const frameFor = (protocol, outcome) => ({ version: 1, role: 'direct_cancellation_compare', protocol, jobId: ids[protocol], outcome });

function replay(frame) {
  const input = [{ probe: 1 }, frame, { close: true }].map(value => JSON.stringify(value) + '\n').join('');
  const run = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${dist}`, runner], {
    input, encoding: 'utf8', timeout: 5_000,
  });
  assert.ifError(run.error);
  const [probe, ...replies] = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(probe.version, 1);
  assert.ok(Array.isArray(probe.loadedLibraries));
  return { status: run.status, replies };
}

for (const protocol of [1, 2]) {
  for (const [outcome, [exit, stdoutBytes, stdoutSha256]] of Object.entries(expected[protocol])) {
    test(`private runner matches native Direct v${protocol} cancellation ${outcome}`, () => {
      assert.deepEqual(replay(frameFor(protocol, outcome)), {
        status: 0, replies: [{ exit, stdoutBytes, stdoutSha256, stderrBytes: 0 }],
      });
    });
  }
}

test('private runner refuses unnormalized cancellation views', () => {
  const frame = frameFor(2, 'acknowledged');
  for (const input of [
    { ...frame, protocol: '2' }, { ...frame, jobId: frame.jobId.toUpperCase() },
    { ...frame, outcome: 'cancelled' }, { ...frame, cancellation_applied: true },
  ]) {
    assert.deepEqual(replay(input), { status: 2, replies: [] });
  }
});
