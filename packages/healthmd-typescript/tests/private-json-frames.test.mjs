import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePrivateBase64, readPrivateJsonFrames } from '../dist/desktop/internal/private-json-frames.mjs';

async function collect(chunks, limit) {
  const result = [];
  for await (const frame of readPrivateJsonFrames(chunks, limit)) result.push(frame);
  return result;
}

test('private pipes preserve exact split UTF-8, legal CRLF, and multiple frames per read', async () => {
  const value = Buffer.from('{"tag":"日本"}');
  assert.deepEqual(await collect([
    value.subarray(0, 9), value.subarray(9), Buffer.from('\r\n{}\n[]\n'),
  ], value.length + 1), [{ tag: '日本' }, {}, []]);
  assert.deepEqual(await collect([Buffer.from('{}'), Buffer.from('\n')], 2), [{}]);
});

test('an overlong frame closes the producer before it can deliver the terminator', async () => {
  let closed = false;
  async function* source() {
    try {
      yield Buffer.from('{"long":');
      yield Buffer.from('"too many bytes"');
      assert.fail('oversized frame must fail before the next read');
    } finally {
      closed = true;
    }
  }
  await assert.rejects(collect(source(), 16), /oversized native frame/);
  assert.equal(closed, true);
  await assert.rejects(collect([Buffer.from('{"value":"日"}\n')], 13), /oversized native frame/);
});

test('truncated frames and invalid UTF-8 are refused before JSON can enter either runner', async () => {
  await assert.rejects(collect([Buffer.from('{}')], 16), /incomplete native frame/);
  const invalid = Buffer.from([34, 0xff, 34, 10]);
  await assert.rejects(collect([invalid], 16), TypeError);
  await assert.rejects(collect([Buffer.from('\ufeff{}\n')], 16), SyntaxError);
});

test('each binary field keeps its own decoded budget and canonical padding', () => {
  assert.deepEqual(decodePrivateBase64('AQI=', 2), Buffer.from([1, 2]));
  assert.deepEqual(decodePrivateBase64('', 0), Buffer.alloc(0));
  for (const value of ['AQI', 'AR==', 'AQID', 'AQIDBA==', 'AQ I=']) {
    assert.throws(() => decodePrivateBase64(value, 2), /invalid native bytes/);
  }
});
