import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareDirectV3QueryRequest } from '../dist/protocol/direct-v3-query-request.js';

const fixturePath = process.env.HEALTHMD_TEST_DIRECT_V3_SWIFT_FIXTURE ??
  new URL('../../../packages/contracts/direct-protocol/v3/fixtures/swift-reference.json', import.meta.url);
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const reference = fixture.query_request.queryRequest._0;
const peer = fixture.hello.hello._0;
const pause = async () => {};

function input(query = reference.query, change = {}) {
  return { requestId: reference.requestID, createdAt: reference.createdAt, detailLevel: reference.detailLevel,
    query: Buffer.from(JSON.stringify(query)), ...change };
}

test('v3 request matches the frozen Swift control bytes and limit values', async () => {
  const prepared = await prepareDirectV3QueryRequest(input(), peer, pause);
  assert.equal(Buffer.from(prepared.wire).toString(), JSON.stringify(fixture.query_request));
  assert.equal(prepared.maximumItems, 250);
  assert.equal(prepared.maximumBytes, 262_144);
});

test('v3 request requires admitted iOS peer, schema, detail, UUID and native time', async () => {
  assert.equal(await prepareDirectV3QueryRequest(input(), { ...peer, platform: 'android' }, pause), undefined);
  assert.equal(await prepareDirectV3QueryRequest(input({ ...reference.query, schema_version: 2 }), peer, pause), undefined);
  for (const change of [
    { requestId: reference.requestID + '\n' }, { createdAt: '2026-02-30T00:00:00Z' },
    { createdAt: '2023-11-14T22:13:20+00:00' }, { detailLevel: 'raw' },
    { query: Buffer.from([0xff]) }, { query: Buffer.alloc(2_097_153) },
  ]) {
    assert.equal(await prepareDirectV3QueryRequest(input(reference.query, change), peer, pause), undefined);
  }
});

test('v3 negotiation snapshots the query bytes and admitted peer before the runtime yields', async () => {
  const candidate = input();
  const peerCopy = structuredClone(peer);
  await prepareDirectV3QueryRequest(candidate, peerCopy, async () => assert.fail('short query did not need to yield'));
  const space = Buffer.alloc(70_000, 32);
  const padded = Buffer.concat([space, candidate.query]);
  let yielded = false;
  const result = await prepareDirectV3QueryRequest({ ...candidate, query: padded }, peerCopy, async () => {
    if (yielded) return;
    yielded = true;
    padded.fill(0);
    peerCopy.query.operations.length = 0;
    peerCopy.query.maximumPageBytes = 1;
  });
  assert.ok(yielded);
  assert.equal(result.maximumBytes, 262_144);
  assert.equal(Buffer.from(result.wire).toString(), JSON.stringify(fixture.query_request));
});

const nativeOracle = process.env.HEALTHMD_TEST_DIRECT_V3_REQUEST_ORACLE;
if (nativeOracle) {
  for (const { name, query, expected, peer, ...fields } of JSON.parse(readFileSync(nativeOracle, 'utf8'))) {
    test('v3 exact Rust wire oracle ' + name, async () => {
      const result = await prepareDirectV3QueryRequest({ ...fields, query: Buffer.from(query) }, peer, pause);
      assert.deepEqual(result ? { ...result, wire: Buffer.from(result.wire).toString() } : null, expected);
    });
  }
}
