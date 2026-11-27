import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { canonical } from '../dist/desktop/internal/native-query.js';
import { losslessJson } from '../dist/encoding/json.js';
import { normalizeQueryInvocation } from '../dist/operations/internal/query-invocation.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const raw = readFileSync(new URL('./fixtures/desktop-query-normalization-rust-v1.json', import.meta.url));
assert.equal(sha256(raw), '3510c1de5876b75b24520c1ba3d9c3014bf020505025c6bd52a56e66fee304ba');

test('all native query families normalize to the pinned Rust invocation bytes', async () => {
  const { cases } = JSON.parse(raw);
  assert.equal(new Set(cases.map(item => item.operation)).size, 14);
  for (const item of cases) {
    const bytes = Buffer.from(item.arguments_utf8);
    const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
    assert.ok(parsed.ok, item.operation);
    const normalized = normalizeQueryInvocation(item.operation, parsed.value);
    assert.ok(normalized.ok, item.operation);
    const { allPages, detailLevel, query } = normalized.invocation;
    const packet = await canonical({ kind: 'object', entries: [
      { key: 'all_pages', value: { kind: 'boolean', value: allPages } },
      { key: 'detail_level', value: { kind: 'string', value: detailLevel } },
      { key: 'query', value: query },
    ] });
    assert.equal(packet.length, item.bytes, item.operation);
    assert.equal(sha256(packet), item.sha256, item.operation);
  }
});

test('Agent Data query normalization refuses extra fields on all-available selectors', async () => {
  const defaults = { detail_level: 'common', metrics: { type: 'all_available' } };
  for (const [selector, extra] of [
    ['metrics', { metric_ids: ['synthetic-metric'] }],
    ['sources', { source_ids: ['synthetic-source'] }],
    ['dates', { start_date: '2026-01-01' }],
    ['times', { start_inclusive: '2026-01-01T00:00:00Z' }],
  ]) {
    const args = { ...defaults, [selector]: { type: 'all_available', ...extra } };
    const bytes = Buffer.from(JSON.stringify(args));
    const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
    assert.ok(parsed.ok, selector);
    assert.deepEqual(normalizeQueryInvocation('healthmd_data_records', parsed.value),
      { ok: false, message: 'invalid agent data query' }, selector);
  }
});
