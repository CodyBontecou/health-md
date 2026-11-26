import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { writeDirectV1ExtractionJson, writeDirectV1ExtractionJsonl } from '../dist/protocol/direct-v1-extraction.js';

const date = '2026-01-01';
const day = {
  date, status: 'complete', sampleCount: '0', recordCount: '0', queryStatusCounts: {},
  integrityWarningCount: '0', integrityWarningCodes: [], partialFailureCount: '0', partialFailureTypes: [],
  documentByteCount: '0',
};
const selection = { metricIDs: [], sourceIDs: [], detailLevel: 'summary', objectPaths: [], fieldPointers: [] };
const input = { profile: 'health_data_projection', days: [day], sourceVersions: [], selection, pointers: [] };
const idle = async () => {};
const unexpected = async () => assert.fail('unexpected native operation');

function sink() {
  const parts = [];
  return {
    async write(bytes) {
      assert.ok(bytes.length <= 65_536);
      parts.push(Buffer.from(bytes));
    },
    bytes() { return Buffer.concat(parts); },
  };
}

test('refuses the wrong profile and malformed pointer before writes or document reads', async () => {
  for (const request of [
    { ...input, profile: 'canonical_source_records_v1' },
    { ...input, pointers: ['/~2'] },
    { ...input, pointers: ['/bad\n'] },
  ]) {
    let touched = false;
    const forbidden = () => { touched = true; return unexpected(); };
    assert.deepEqual(await writeDirectV1ExtractionJson(request, { write: forbidden }, forbidden, idle),
      { status: 'invalid_transfer' });
    assert.equal(touched, false);
  }
});

test('rejects an exact-length projection whose retained source version changed', async () => {
  for (const [version, declared] of [['8', '7'], ['8.0', '8']]) {
    const data = Buffer.from(`{"schema":"healthmd.health_data","schema_version":${version},"date":"${date}","value":3}`);
    const target = sink();
    const result = await writeDirectV1ExtractionJson({
      ...input, days: [{ ...day, documentByteCount: String(data.length) }], sourceVersions: [[date, Number(declared)]],
      pointers: ['/value'],
    }, target, async function* () { yield data; }, idle);
    assert.deepEqual(result, { status: 'invalid_transfer' });
    assert.equal(target.bytes().toString(), '{"protocol":"healthmd.extract_result","protocol_version":1,"projections":[');
  }
});

test('enforces the native JSONL day limit before reading any staged entries', async () => {
  let read = false;
  const staged = {
    byteCount: '64', documentByteCounts: [String(64 * 1024 ** 2 + 1)],
    entries: (async function* () { read = true; yield Buffer.from('{}'); })(),
    readReceipt: unexpected,
  };
  assert.deepEqual(await writeDirectV1ExtractionJsonl(staged, sink(), sink(), idle),
    { status: 'invalid_transfer' });
  assert.equal(read, false);
});

test('preserves native JSONL failure classification for line writes and receipt writes', async () => {
  function source() {
    return {
      byteCount: '64', documentByteCounts: ['2'],
      entries: (async function* () { yield Buffer.from('{}'); })(),
      async readReceipt() { return Buffer.from('{}'); },
    };
  }
  const unavailable = { async write() { throw Error('synthetic sink failure'); } };
  assert.deepEqual(await writeDirectV1ExtractionJsonl(source(), unavailable, sink(), idle),
    { status: 'invalid_transfer' });
  assert.deepEqual(await writeDirectV1ExtractionJsonl(source(), sink(), unavailable, idle),
    { status: 'storage_error' });
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_EXTRACTION_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 extraction / ${row.name}`, async () => {
      const output = sink();
      const result = await writeDirectV1ExtractionJson(row.input, output, async function* (date) {
        assert.ok(Object.hasOwn(row.streams, date), 'native did not read a spool for this date');
        for (const entry of row.streams[date]) yield Buffer.from(entry, 'base64');
      }, idle);
      const { output: expectedOutput, ...expected } = row.expected;
      assert.deepEqual(result, expected);
      if (expectedOutput !== undefined) assert.deepEqual(output.bytes(), Buffer.from(expectedOutput, 'base64'));
      if (row.conversion) {
        const data = sink();
        const receipt = sink();
        const jsonl = await writeDirectV1ExtractionJsonl({
          byteCount: row.conversion.sourceByteCount,
          documentByteCounts: row.input.days.map(day => day.documentByteCount),
          entries: (async function* () {
            for (const entry of row.conversion.entries) yield Buffer.from(entry, 'base64');
          })(),
          async readReceipt() { return Buffer.from(row.conversion.receipt, 'base64'); },
        }, data, receipt, idle);
        assert.deepEqual(jsonl, row.conversion.expected);
        assert.deepEqual(data.bytes(), Buffer.from(row.conversion.data, 'base64'));
        assert.deepEqual(receipt.bytes(), Buffer.from(row.conversion.sidecar, 'base64'));
      }
    });
  }
}
