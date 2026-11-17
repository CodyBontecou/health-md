import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { collectQueryPages } from '../dist/operations/internal/query-pages.js';
import { AgentDataCatalogFailure } from '../dist/operations/agent-data-catalog.js';
import { losslessJson } from '../dist/encoding/json.js';

const bytes = readFileSync(new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/query-pages-boundaries-rust-v1.json', import.meta.url));
assert.equal(createHash('sha256').update(bytes).digest('hex'), '772390dee3c8f377ec3980e71649432ac4f77212fa53faa09d62576c769d35a6');
const corpus = JSON.parse(bytes);
assert.equal(corpus.actual.exit, 0);
assert.equal(corpus.actual.stderr_utf8, '');
const inputs = JSON.parse(corpus.inputs_json_utf8), oracle = JSON.parse(corpus.actual.stdout_utf8);
// Prove inspection preserves every original Rust token before using subtree text.
assert.equal(JSON.stringify(oracle) + '\n', corpus.actual.stdout_utf8);
assert.equal(inputs.cases.length, 8);
assert.equal(oracle.cases.length, inputs.cases.length);
const field = (value, key) => value?.kind === 'object' ? value.entries.findLast(e => e.key === key)?.value : undefined;
async function parse(text) {
  const bytes = Buffer.from(text);
  const result = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
  assert.ok(result.ok);
  return result.value;
}
async function canonical(value) {
  const chunks = [];
  await losslessJson.writeCanonical(value, { async write(bytes) { chunks.push(Buffer.from(bytes)); } }, async () => {});
  return Buffer.concat(chunks).toString();
}

test('actual Rust traversal boundaries: exact aggregates/errors, requested cursors and backend effects', async () => {
  const source = await parse(corpus.inputs_json_utf8);
  for (let index = 0; index < inputs.cases.length; index++) {
    const input = inputs.cases[index], expected = oracle.cases[index];
    assert.equal(input.case_id, expected.case_id);
    assert.ok(Number.isSafeInteger(input.limits.maximumPages));
    assert.ok(Number.isSafeInteger(input.limits.maximumBytes));
    const steps = field(field(source, 'cases').items[index], 'steps').items;
    const cursors = [], backendFailures = [];
    let at = 0, result, failure;
    try {
      result = await collectQueryPages(input.arguments.page.cursor ?? null, async cursor => {
        cursors.push(cursor);
        const step = steps[at++]; assert.ok(step, 'must not fetch an unplanned page');
        const error = field(step, 'error');
        if (error) {
          const failure = new AgentDataCatalogFailure(field(error, 'code').value, field(error, 'message').value, 'query');
          backendFailures.push(failure); throw failure;
        }
        // Each distinct source page transfers its owned lossless AST once.
        const page = field(step, 'page'); assert.ok(page); return page;
      }, input.limits);
    } catch (error) { failure = error; }
    assert.deepEqual(cursors, expected.backend_requests.map(request => request.page.cursor ?? null), input.case_id);
    assert.equal(steps.length - at, expected.remaining_steps, input.case_id);
    if ('success' in expected.outcome) {
      assert.equal(failure, undefined, input.case_id);
      assert.equal(await canonical(result), JSON.stringify(expected.outcome.success), input.case_id);
    } else {
      assert.ok(failure instanceof AgentDataCatalogFailure, input.case_id);
      assert.equal(failure.phase, 'query');
      assert.equal(failure.code, expected.outcome.error.code, input.case_id);
      assert.equal(failure.message, expected.outcome.error.message, input.case_id);
      // These Rust metadata fields have no separate collector API; do not claim one.
      assert.equal(expected.outcome.error.retryable, false);
      assert.equal(expected.outcome.error.job_id, null);
      assert.equal(expected.outcome.error.wake_window_seconds, null);
      if (backendFailures.length) assert.equal(failure, backendFailures[0]);
    }
  }
});
