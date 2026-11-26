import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planDirectV1TerminalControl } from '../dist/protocol/direct-v1-terminal-control.js';
import { replayDirectV1TerminalControl } from '../dist/desktop/internal/direct-cli-hello-replay.mjs';

const jobID = '00000000-0000-4000-8000-000000000001';
const crossed = { kind: 'cancel_acknowledged', jobID: '00000000-0000-4000-8000-000000000002' };

test('ignores a foreign acknowledgement only in a live unfinished transfer', () => {
  assert.equal(planDirectV1TerminalControl({ jobID, finalized: false, message: crossed }), 'ignore');
  assert.equal(planDirectV1TerminalControl({ jobID, finalized: true, message: crossed }), 'unexpected_message');
  assert.equal(planDirectV1TerminalControl({ jobID, finalized: null, message: crossed }), 'unexpected_message');
});

test('the private role accepts only typed terminal control facts', () => {
  const input = { jobID, finalized: false, message: crossed };
  const frame = { version: 1, role: 'direct_v1_terminal_control_compare', input };
  assert.deepEqual(replayDirectV1TerminalControl(frame), { action: 'ignore' });
  assert.throws(() => replayDirectV1TerminalControl({
    ...frame, input: { ...input, message: { ...crossed, localPath: '/synthetic/unbound' } },
  }));
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_TERMINAL_CONTROL_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 terminal control / ${row.name}`, () => {
      assert.equal(planDirectV1TerminalControl(row.input), row.expected.action);
      assert.deepEqual(replayDirectV1TerminalControl({
        version: 1, role: 'direct_v1_terminal_control_compare', input: row.input,
      }), row.expected);
    });
  }
}
