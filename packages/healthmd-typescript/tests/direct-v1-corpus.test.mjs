import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { verifyDirectV1Corpus } from '../dist/protocol/direct-v1-corpus.js';

const DATE = '2026-01-01';
const FILE = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readers(spools) {
  return async () => {
    const chunks = [];
    return {
      async append(index) {
        if (!Object.hasOwn(spools, index)) throw Error('synthetic missing spool');
        chunks.push(Buffer.from(spools[index], 'utf8'));
      },
      async digest() { return digest(Buffer.concat(chunks)); },
      async rawIdentity() {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const archive = parsed.healthkit_record_archive;
          return { schema: parsed.schema, schemaVersion: parsed.schema_version, date: parsed.date,
            ...(archive == null ? {} : { archive: { schema: archive.schema, schemaVersion: archive.schema_version } }) };
        } catch {
          return null;
        }
      },
    };
  };
}

test('preserves native raw digest I/O before checking the terminal segment', async () => {
  function corpus(mode, itemID) {
    return {
      mode, resolvedDates: [DATE], expectsArchive: false,
      manifests: [{ itemID, byteCount: '2', sha256: digest('ab') }],
      partitions: [{ index: '0', byteCount: '1', itemSegment: { itemID, offset: '0', itemByteCount: '2', isFinalSegment: false } }],
    };
  }
  const trace = [];
  const open = async () => ({
    async append(index) { trace.push(index); },
    async digest() { trace.push('digest'); throw Error('synthetic staged read error'); },
    async rawIdentity() { assert.fail('identity is unavailable until the digest and tail match'); },
  });
  assert.deepEqual(await verifyDirectV1Corpus(corpus('raw', DATE), open), { status: 'storage_error' });
  assert.deepEqual(trace.splice(0), ['0', 'digest']);
  assert.deepEqual(await verifyDirectV1Corpus(corpus('file', FILE), open), { status: 'invalid_transfer' });
  assert.deepEqual(trace, ['0']);
});

test('uses accepted raw date order and snapshots descriptors before native I/O', async () => {
  const second = '2026-01-02';
  const declared = [second, DATE];
  const spools = Object.fromEntries(declared.map((date, index) => [index,
    JSON.stringify({ schema: 'healthmd.health_data', schema_version: 8, date })]));
  const corpus = {
    mode: 'raw', resolvedDates: declared, expectsArchive: false,
    manifests: declared.map((itemID, index) => ({
      itemID, byteCount: String(Buffer.byteLength(spools[index])), sha256: digest(spools[index]),
    })),
    partitions: declared.map((itemID, index) => {
      const byteCount = String(Buffer.byteLength(spools[index]));
      return { index: String(index), byteCount, itemSegment: { itemID, offset: '0', itemByteCount: byteCount, isFinalSegment: true } };
    }),
  };
  const trace = [];
  const open = readers(spools);
  const actual = await verifyDirectV1Corpus(corpus, async manifest => {
    trace.push(manifest.itemID);
    corpus.resolvedDates.reverse();
    corpus.partitions[1].itemSegment.offset = '3';
    corpus.manifests[1].sha256 = 'crossed';
    return open(manifest);
  });
  assert.deepEqual(trace, [second, DATE]);
  assert.deepEqual(actual, { status: 'verified', sourceVersions: [[DATE, 8], [second, 8]] });
});

test('rejects a wrong logical digest before exposing the raw identity adapter', async () => {
  const corpus = {
    mode: 'raw', resolvedDates: [DATE], expectsArchive: false,
    manifests: [{ itemID: DATE, byteCount: '1', sha256: digest('a') }],
    partitions: [{ index: '0', byteCount: '1', itemSegment: { itemID: DATE, offset: '0', itemByteCount: '1', isFinalSegment: true } }],
  };
  let reads = 0;
  assert.deepEqual(await verifyDirectV1Corpus(corpus, async () => ({
    async append() {},
    async digest() { return digest('b'); },
    async rawIdentity() { reads++; return null; },
  })), { status: 'invalid_transfer' });
  assert.equal(reads, 0);
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_CORPUS_ORACLE;
if (oracle) {
  for (const { name, corpus, spools, expected } of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 corpus / ${name}`, async () => {
      assert.deepEqual(await verifyDirectV1Corpus(corpus, readers(spools)), expected);
    });
  }
}
