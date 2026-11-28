import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planAppleFileBackedAppend } from '../dist/operations/internal/apple-file-backed-append.js';

const sha = data => createHash('sha256').update(data).digest('hex');
const bytes = readFileSync(new URL('fixtures/apple-file-backed-append-native-v1.json', import.meta.url));
assert.equal(sha(bytes), '2027ace6e6e607cc1b2c0df9b65f544fc9862bef7c0ff71a98137c8f804f3cb9');
const { cases, native_short_pair_count } = JSON.parse(bytes);
assert.equal(native_short_pair_count, 4096);
const active = { isCancelled: () => false };

function ports(existing, incoming, reads) {
  function reader(side, data) {
    return async (offset, length) => {
      reads.push([side, offset, length]);
      assert.ok(data && Number(offset) + length <= data.length);
      return data.subarray(Number(offset), Number(offset) + length);
    };
  }
  return { readDestination: reader('destination', existing), readSource: reader('source', incoming) };
}

test('file-backed Apple Append matches the native action and exact bytes', async () => {
  for (const row of cases) {
    const existing = row.existing_base64 === null ? null : Buffer.from(row.existing_base64, 'base64');
    const incoming = Buffer.from(row.incoming_base64, 'base64');
    const reads = [];
    const decision = await planAppleFileBackedAppend({
      destinationBytes: existing === null ? null : BigInt(existing.length),
      sourceBytes: BigInt(incoming.length),
    }, ports(existing, incoming, reads), active);
    const final = decision.action === 'keep' ? existing
      : decision.action === 'append' ? Buffer.concat([existing, Buffer.from('\n\n'), incoming])
      : incoming;
    assert.equal(decision.action, row.action, row.name);
    assert.equal(decision.outputBytes, BigInt(row.output_bytes), row.name);
    assert.equal(final.length, row.output_bytes, row.name);
    assert.equal(sha(final), row.output_sha256, row.name);
    if (existing === null) assert.deepEqual(reads, [], row.name);
  }
});

test('Append examines only the terminal block in bounded native reads', async () => {
  const maximum = 128 * 1024;
  const payload = Buffer.alloc(maximum + 7, 255);
  const prefix = Buffer.from('earlier contents');
  const existing = Buffer.concat([prefix, Buffer.from('\n\n'), payload]);
  const reads = [];
  const decision = await planAppleFileBackedAppend({
    destinationBytes: BigInt(existing.length), sourceBytes: BigInt(payload.length),
  }, ports(existing, payload, reads), active);
  assert.deepEqual(decision, { action: 'keep', outputBytes: BigInt(existing.length) });
  assert.deepEqual(reads, [
    ['destination', BigInt(prefix.length), 2],
    ['destination', BigInt(prefix.length + 2), maximum],
    ['source', 0n, maximum],
    ['destination', BigInt(prefix.length + 2 + maximum), 7],
    ['source', BigInt(maximum), 7],
  ]);
});

test('Append preserves the native decision over 4,096 short byte pairs', async () => {
  const corpus = Array.from({ length: 64 }, (_, index) => {
    const number = index + 1;
    return Buffer.from(Array.from({ length: Math.floor(Math.log2(number)) },
      (_, shift) => (number >> shift) & 1 ? 0xff : 0x0a));
  });
  for (const existing of corpus) {
    for (const incoming of corpus) {
      const block = Buffer.concat([Buffer.from([0x0a, 0x0a]), incoming]);
      const keep = existing.equals(incoming) || existing.subarray(-block.length).equals(block);
      const decision = await planAppleFileBackedAppend({
        destinationBytes: BigInt(existing.length), sourceBytes: BigInt(incoming.length),
      }, ports(existing, incoming, []), active);
      assert.deepEqual(decision, { action: keep ? 'keep' : 'append',
        outputBytes: BigInt(existing.length + (keep ? 0 : block.length)) });
    }
  }
});

test('Append owns the observed bytes before the native source reader can reuse its buffer', async () => {
  const buffer = new Uint8Array(3);
  const plan = await planAppleFileBackedAppend({ destinationBytes: 3n, sourceBytes: 3n }, {
    readDestination: async () => buffer.fill(1),
    readSource: async () => buffer.fill(2),
  }, active);
  assert.deepEqual(plan, { action: 'append', outputBytes: 8n });
});

test('stale reads, cancellation and unrepresentable lengths withhold a decision', async () => {
  const neverRead = async () => assert.fail('unexpected native read');
  const cancelled = { isCancelled: () => true };
  await assert.rejects(planAppleFileBackedAppend({ destinationBytes: null, sourceBytes: 0n },
    { readSource: neverRead, readDestination: neverRead }, cancelled), { message: 'cancelled' });

  let stopped = false;
  await assert.rejects(planAppleFileBackedAppend({ destinationBytes: 2n, sourceBytes: 2n }, {
    readDestination: async () => { stopped = true; return new Uint8Array(2); },
    readSource: neverRead,
  }, { isCancelled: () => stopped }), { message: 'cancelled' });

  await assert.rejects(planAppleFileBackedAppend({ destinationBytes: 2n, sourceBytes: 2n }, {
    readDestination: async () => new Uint8Array(1),
    readSource: neverRead,
  }, active), { message: 'invalid_append_read' });

  const max = (1n << 64n) - 1n;
  await assert.rejects(planAppleFileBackedAppend({ destinationBytes: max, sourceBytes: 2n }, {
    readDestination: async (offset, length) => {
      assert.equal(offset, max - 4n);
      assert.equal(length, 2);
      return new Uint8Array(2);
    },
    readSource: neverRead,
  }, active), { message: 'append_size_overflow' });
  for (const sourceBytes of [-1n, max + 1n, 2]) {
    await assert.rejects(planAppleFileBackedAppend({ destinationBytes: null, sourceBytes },
      { readSource: neverRead, readDestination: neverRead }, active), { message: 'invalid_append_byte_count' });
  }
});
