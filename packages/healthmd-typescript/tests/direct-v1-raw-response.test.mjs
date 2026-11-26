import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { writeDirectV1RawResponse } from '../dist/protocol/direct-v1-raw-response.js';

const date = '2026-01-01';
const day = {
  date, status: 'complete', sampleCount: '0', recordCount: '0', queryStatusCounts: {},
  integrityWarningCount: '0', integrityWarningCodes: [], partialFailureCount: '0', partialFailureTypes: [],
  documentByteCount: '0',
};
const input = {
  jobID: '12345678-ABCD-4567-8901-123456789ABC', profile: 'health_data_projection',
  createdAtMillis: '2026-01-01T10:00:00.000Z', sourceDeviceName: 'Synthetic', days: [day],
};
const yieldNow = async () => {};

function bufferSink() {
  const parts = [];
  return {
    async write(bytes) {
      assert.ok(bytes.length <= 65_536);
      parts.push(Buffer.from(bytes));
    },
    bytes() { return Buffer.concat(parts); },
  };
}

test('streams large daily bytes unchanged through a bounded staged sink', async () => {
  const body = Buffer.from(' {"measurement":1e+002,"note":"' + 'é'.repeat(70_000) + '"}\n');
  const response = { ...input, days: [{
    ...day, failureCode: 'é'.repeat(70_000), documentByteCount: String(body.length),
  }] };
  let yields = 0;
  const sink = bufferSink();
  const result = await writeDirectV1RawResponse(response, sink, async function* (selected) {
    assert.equal(selected, date);
    yield body;
  }, async () => { yields++; });
  const bytes = sink.bytes();
  assert.deepEqual(result, { status: 'written', responseStatus: 'success', byteCount: String(bytes.length) });
  assert.ok(bytes.includes(body));
  assert.ok(yields >= 2);
});

test('stops reading days on native sink failure without returning a finish verdict', async () => {
  const requested = [];
  const days = [
    { ...day, documentByteCount: '5' },
    { ...day, date: '2026-01-02', documentByteCount: '5' },
  ];
  const result = await writeDirectV1RawResponse({ ...input, days }, {
    async write(bytes) {
      if (Buffer.from(bytes).equals(Buffer.from(' true'))) throw Error('synthetic sink failure');
    },
  }, async function* (selected) {
    requested.push(selected);
    yield Buffer.from(' true');
    assert.fail('the stream must stop after the sink rejects');
  }, yieldNow);
  assert.deepEqual(result, { status: 'storage_error' });
  assert.deepEqual(requested, [date]);
});

test('snapshots manifest metadata before async output', async () => {
  const source = { ...input, days: [{ ...day, queryStatusCounts: { success: '2' } }] };
  const sink = bufferSink();
  const result = await writeDirectV1RawResponse(source, {
    async write(bytes) {
      source.days[0].status = 'missing';
      source.days[0].queryStatusCounts.success = '3';
      await sink.write(bytes);
    },
  }, async function* () { assert.fail('an empty day has no spool reads'); }, yieldNow);
  assert.equal(result.status, 'written');
  const raw = JSON.parse(sink.bytes()).raw_result;
  assert.equal(raw.days[0].status, 'complete');
  assert.equal(raw.capture_summary.query_status_counts.success, 2);
});

const oracle = process.env.HEALTHMD_TEST_DIRECT_V1_RAW_RESPONSE_ORACLE;
if (oracle) {
  for (const row of JSON.parse(readFileSync(oracle, 'utf8'))) {
    test(`native Direct v1 raw response / ${row.name}`, async () => {
      const sink = bufferSink();
      const result = await writeDirectV1RawResponse(row.input, sink, async function* (date) {
        assert.ok(Object.hasOwn(row.streams, date), 'native did not read a spool for this date');
        for (const body of row.streams[date]) {
          if (body === null) throw Error('synthetic missing spool');
          yield Buffer.from(body, 'base64');
        }
      }, yieldNow);
      const { output, ...expected } = row.expected;
      assert.deepEqual(result, expected);
      if (output) assert.deepEqual(sink.bytes(), Buffer.from(output, 'base64'));
    });
  }
}
