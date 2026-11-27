import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

const bundle = readFileSync(new URL(
  '../build/archive-endpoint-attention-host-conformance/archive-endpoint-attention-host.js', import.meta.url), 'utf8');
const context = createContext({}, { codeGeneration: { strings: false, wasm: false } });
runInContext(bundle, context);
const host = context.HealthMdArchiveEndpointAttentionHost;
const failed = httpStatus => ({ failed: true, httpStatus });
const wroteOutput = { failed: false, httpStatus: null };
const encode = runs => JSON.stringify({ version: 1, runs });

test('Archive endpoint attention counts the newest failure streak and reports one common status', () => {
  assert.deepEqual(Object.keys(host), ['execute']);
  assert.equal(Object.isFrozen(host), true);
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/archive-endpoint-attention-v1.json', import.meta.url), 'utf8'));
  assert.equal(fixture.version, 1);
  assert.equal(fixture.cases.length, 8);
  for (const { id, request, result } of fixture.cases) {
    assert.equal(host.execute(JSON.stringify(request)), JSON.stringify(result), id);
  }
  assert.equal(host.execute(encode(Array.from({ length: 256 }, () => failed(999)))),
    '{"failureCount":256,"repeatedHttpStatus":999}');
});

test('Archive endpoint attention refuses unbounded requests and fields outside numeric native facts', () => {
  for (const request of [
    null, {}, 'null', '[]', '{', ' '.repeat(16 * 1024 + 1),
    '{"version":2,"runs":[]}', '{"version":1,"runs":[],"target":"synthetic"}',
    '{"version":1,"runs":{}}', encode([{}]), encode([{ failed: 'true', httpStatus: 503 }]),
    encode([{ ...failed(503), description: 'HTTP 503' }]), encode([failed('503')]),
    encode([failed(-1)]), encode([failed(1000)]), encode([failed(5.03)]),
    encode([wroteOutput, failed('503')]),
    encode(Array.from({ length: 257 }, () => failed(null))),
  ]) {
    assert.throws(() => host.execute(request), { message: 'archive_endpoint_attention_request_rejected' });
  }
});
