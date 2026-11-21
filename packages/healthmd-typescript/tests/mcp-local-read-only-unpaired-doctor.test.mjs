import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  PrivateLocalReadOnlySourceRecordsScope,
  serveSyntheticLocalReadOnlyUnpairedDoctor as serve,
} from '../dist/desktop/mcp-local-read-only-source-records-conformance.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-read-only-unpaired-doctor-native-v1.json', import.meta.url));
assert.equal(hash(raw), 'ee5a43948ccfb132d01a724e74d0f23a9f4477f79e58b32efc3bbd32724522bb');
const { native_receipt_sha256, sample, repeat_native_pid, repeat_stdout_sha256 } = JSON.parse(raw);
const marker = Object.freeze({
  schema: 'healthmd.private_local_read_only_unpaired_doctor', schemaVersion: 1, hasRead: true,
});
const status = Object.freeze({ source: 'unpaired', wake: 'disabled_wait_only' });
const frames = sample.stdin_utf8.match(/[^\n]+\n/g);
const prefix = sample.stdout_utf8.split('\n').slice(0, 3).join('\n') + '\n';
const port = readUnpairedDoctor => Object.freeze({ readUnpairedDoctor });
const refused = error => error instanceof PrivateLocalReadOnlySourceRecordsScope;

async function* input(text) {
  const bytes = Buffer.from(text);
  for (let position = 0; position < bytes.length; position += 23) {
    yield bytes.subarray(position, position + 23);
  }
}

test('a one-use host proof renders the complete measured native transcripts', async () => {
  assert.equal(native_receipt_sha256, '83b3ce8fd70843405c14af2cd8346c16eeec6741a631a270ddffd3762f05877c');
  assert.notEqual(sample.native_pid, repeat_native_pid);
  assert.equal(sample.stdout_sha256, repeat_stdout_sha256);
  assert.equal(hash(sample.stdin_utf8), sample.stdin_sha256);
  assert.equal(hash(sample.stdout_utf8), sample.stdout_sha256);
  assert.equal(Buffer.byteLength(sample.stdout_utf8), sample.stdout_bytes);
  const lines = [];
  let reads = 0;
  const native = port(async function () {
    assert.equal(this, native);
    assert.equal(arguments.length, 0);
    assert.equal(lines.join(''), prefix);
    assert.equal(++reads, 1);
    return status;
  });
  await serve(marker, input(sample.stdin_utf8), async line => lines.push(line), native);
  assert.equal(reads, 1);
  assert.equal(lines.join(''), sample.stdout_utf8);
  assert.deepEqual(lines.map(line => Buffer.byteLength(line)), [665, 84, 74, 473]);
});

test('invalid admission precedes input, output, and inspection of host authority', async () => {
  let effects = 0;
  const forbidden = () => { effects++; throw Error('unexpected effect'); };
  const incoming = { get [Symbol.asyncIterator]() { return forbidden(); } };
  const native = new Proxy({}, { getPrototypeOf: forbidden, ownKeys: forbidden });
  for (const invalid of [undefined, { ...marker }, Object.create(marker),
    Object.freeze({ ...marker, hasRead: false }),
    Object.freeze({ ...marker, schema: 'healthmd.private_local_read_only_source_records' }),
    Object.freeze({ ...marker, get hasRead() { return forbidden(); } }),
    Object.freeze({ ...marker, extra: true }),
  ]) await assert.rejects(serve(invalid, incoming, forbidden, native), refused);
  await assert.rejects(serve(marker, incoming, forbidden), refused);
  await assert.rejects(serve(marker, incoming, forbidden, native, null), refused);
  assert.equal(effects, 0);
});

test('crossed or malformed last calls and EOF preserve the prefix without touching host authority', async () => {
  let reflections = 0;
  const forbidden = () => { reflections++; throw Error('unexpected reflection'); };
  const native = new Proxy({}, { getPrototypeOf: forbidden, ownKeys: forbidden });
  for (const final of [
    '', '{\n',
    frames[4].replace('healthmd_doctor', 'healthmd_query'),
    frames[4].replace('"arguments":{}', '"arguments":{"unexpected":true}'),
    frames[4].replace('"arguments":{}', '"arguments":{},"arguments":{}'),
    frames[4].replace('"id":4', '"id":5'),
  ]) {
    const written = [];
    await assert.rejects(serve(marker, input(frames.slice(0, 4).join('') + final),
      async line => written.push(line), native), refused);
    assert.equal(written.join(''), prefix);
  }
  assert.equal(reflections, 0);
});

test('missing, consumed and mismatched host proofs emit no successful doctor response', async () => {
  let accessed = 0;
  const alteredPromise = Promise.resolve(status);
  Object.defineProperty(alteredPromise, 'then', { get() { accessed++; throw new Error('then'); } });
  const natives = [
    undefined, port(async () => { throw new Error('consumed'); }),
    port(async () => ({ ...status })), port(async () => Object.freeze({ ...status, wake: 'enabled' })),
    port(async () => Object.freeze({ ...status, source: 'paired' })),
    port(async () => Object.freeze({ ...status, extra: true })),
    port(() => alteredPromise),
    port(() => ({ get then() { accessed++; throw new Error('then'); } })),
    Object.freeze({ get readUnpairedDoctor() { accessed++; throw new Error('getter'); } }),
  ];
  for (const native of natives) {
    const written = [];
    await assert.rejects(serve(marker, input(sample.stdin_utf8), async line => written.push(line), native), refused);
    assert.equal(written.join(''), prefix);
  }
  assert.equal(accessed, 0);
});

test('a duplicate last request fails before a second host read', async () => {
  let reads = 0;
  await assert.rejects(serve(marker, input(sample.stdin_utf8 + frames[4]), async () => {},
    port(async () => { reads++; return status; })), refused);
  assert.equal(reads, 1);
});
