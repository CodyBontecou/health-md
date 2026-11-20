import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_MCP_DOCTOR_TEST_DIST ?? new URL('../dist/', import.meta.url).pathname;
const {
  serveSyntheticLocalDirectDoctor: serve,
  serveSyntheticLocalDirectMetrics,
  serveSyntheticLocalDirectCapabilities,
  serveSyntheticLocalDirectAppsMetadata,
  PrivateLocalDirectCapabilitiesScope,
} = await import(pathToFileURL(resolve(dist, 'desktop/mcp-local-direct-capabilities-conformance.js')));
const hash = value => createHash('sha256').update(value).digest('hex');
const raw = readFileSync(new URL('./fixtures/mcp-local-direct-doctor-native-v1.json', import.meta.url));
assert.equal(hash(raw), 'c566c77b15e886d1dff413be4b317f331c34040a6da33133c96ce088791db831');
const fixture = JSON.parse(raw);
assert.equal(fixture.native_receipt_sha256, '1521170fd2d3561055f7cca694b7edd37f8bfe76d8a6fef44516a542e2538f39');
const scope = hasRead => Object.freeze({ version: 1, route: 'local_direct_mcp_doctor', hasRead });
const refused = error => error instanceof PrivateLocalDirectCapabilitiesScope &&
  error.message === 'Private LocalDirect MCP capabilities unavailable.';
const frames = sample => sample.stdin_utf8.trimEnd().split('\n').map(line => JSON.parse(line));
const encode = rows => rows.map(row => JSON.stringify(row) + '\n').join('');
const port = read => Object.freeze({ readBoundAndroidV2IdleStatus: read });
async function* source(value) {
  const bytes = new Uint8Array(Buffer.from(value));
  for (let at = 0; at < bytes.length; at += 17) yield bytes.subarray(at, at + 17);
}

// Expectations are verbatim actual Rust stdout, never a TS-derived diagnostic object.
test('six actual native doctor transcripts match entirely with exact one-read/zero-read custody', async () => {
  assert.equal(fixture.fresh_native_processes, 6);
  assert.equal(new Set(fixture.cases.map(row => row.native_pid)).size, 6);
  assert.equal(fixture.native_asserted_initial_capability_reads, 1);
  assert.equal(fixture.native_asserted_other_backend_calls, 0);
  assert.deepEqual(fixture.cases.map(row => row.case_id), [
    'first-available', 'first-locked', 'first-without-read',
    'repeat-available', 'repeat-locked', 'repeat-without-read',
  ]);
  for (const sample of fixture.cases) {
    let reads = 0;
    const written = [];
    const retained = new Uint8Array(Buffer.from(sample.native_status_utf8));
    assert.equal(hash(retained), sample.native_status_sha256);
    const before = retained.slice();
    const native = port(async function () {
      assert.equal(this, native);
      assert.equal(arguments.length, 0);
      assert.deepEqual(written.map(line => JSON.parse(line).id), [1]);
      reads++;
      return retained;
    });
    await serve(scope(sample.has_read), source(sample.stdin_utf8), async line => written.push(line), native);
    assert.equal(reads, sample.native_asserted_doctor_calls);
    assert.deepEqual(retained, before);
    assert.equal(hash(sample.stdin_utf8), sample.stdin_sha256);
    assert.equal(written.join(''), sample.stdout_utf8);
    assert.equal(hash(written.join('')), sample.stdout_sha256);
    assert.equal(Buffer.byteLength(written.join('')), sample.stdout_bytes);
    assert.equal(sample.exit, 0);
    assert.equal(sample.stderr_utf8, '');
    const replies = written.map(line => JSON.parse(line));
    assert.deepEqual(replies.map(row => row.id), [1, 2, 3, 4, 5]);
    if (sample.has_read) {
      assert.equal(replies[1].result.isError, false);
      const diagnostic = JSON.parse(replies[1].result.content[0].text);
      assert.equal(diagnostic.ready, sample.mode === 'available');
      assert.equal(diagnostic.query_ready, false);
      assert.deepEqual(replies.slice(2).map(row => row.error.code), [-32602, -32602, -32602]);
    } else {
      assert.deepEqual(replies.slice(1).map(row => row.error.code), [-32003, -32003, -32003, -32602]);
    }
  }
});

test('marker and arity refusal precede input, native getters, methods and output', async () => {
  let effects = 0;
  async function* input() { effects++; assert.fail('input opened'); }
  const write = async () => { effects++; assert.fail('output written'); };
  const native = port(async () => { effects++; assert.fail('native read'); });
  const markers = [undefined, { ...scope(true) }, Object.create(scope(true)),
    Object.freeze({ ...scope(true), route: 'local_direct_mcp_metrics' }),
    Object.freeze({ ...scope(true), get hasRead() { effects++; return true; } }),
    Object.freeze({ ...scope(true), extra: true }),
  ];
  for (const marker of markers) await assert.rejects(serve(marker, input(), write, native), refused);
  await assert.rejects(serve(scope(true), input(), write), refused);
  await assert.rejects(serve(scope(true), input(), write, native, 'extra'), refused);
  assert.equal(effects, 0);
});

test('denied, malformed and unknown requests do not even reflect on the native capability', async () => {
  const original = frames(fixture.cases[0]);
  let accesses = 0;
  const trap = () => { accesses++; throw Error('private native reflection trap'); };
  const native = new Proxy({}, {
    getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap,
    get: trap, isExtensible: trap,
  });
  for (const hasRead of [true, false]) {
    const written = [];
    const requests = [original[0], original[1], original[3], original[4], original[5]];
    if (!hasRead) requests.splice(2, 0, original[2]);
    await serve(scope(hasRead), source(encode(requests)), async line => written.push(line), native);
    assert.deepEqual(written.slice(1).map(line => JSON.parse(line).error.code),
      hasRead ? [-32602, -32602, -32602] : [-32003, -32003, -32003, -32602]);
    assert.equal(accesses, 0);
  }
  for (const rows of [[original[2]], [original[0], original[2]]]) {
    await assert.rejects(serve(scope(true), source(encode(rows)), async () => {}, native), refused);
    assert.equal(accesses, 0);
  }
  // The same invalid capability is inspected only once a valid request has been admitted.
  const written = [];
  await assert.rejects(serve(scope(true), source(fixture.cases[0].stdin_utf8),
    async line => written.push(line), native), refused);
  assert.equal(accesses, 1);
  assert.deepEqual(written.map(line => JSON.parse(line).id), [1]);
});

test('closed native Promise/owned canonical byte response rejects before any doctor stdout', async () => {
  const sample = fixture.cases[0];
  const original = Buffer.from(sample.native_status_utf8);
  const modified = Buffer.from(sample.native_status_utf8.replace('Android', 'Otherxx'));
  let getterEffects = 0;
  const thenable = Object.freeze({ get then() { getterEffects++; assert.fail('then getter'); } });
  const poisonedPromise = Promise.resolve(original);
  Object.defineProperty(poisonedPromise, 'then', { get() { getterEffects++; assert.fail('own then getter'); } });
  const native = port(async () => new Uint8Array(original));
  const ports = [undefined, {}, Object.create(native),
    { ...native }, Object.freeze({ ...native, extra: 1 }),
    Object.freeze({ get readBoundAndroidV2IdleStatus() { getterEffects++; assert.fail('native method getter'); } }),
    Object.freeze({ readBoundAndroidV2IdleStatus: 1 }),
  ];
  for (const candidate of ports) {
    const written = [];
    await assert.rejects(serve(scope(true), source(sample.stdin_utf8), async line => written.push(line), candidate), refused);
    assert.deepEqual(written.map(line => JSON.parse(line).id), [1]);
  }
  const returns = [
    () => thenable, () => original, () => poisonedPromise,
    async () => 'not bytes', async () => new Uint8Array(356),
    async () => new Uint8Array(Buffer.from('not JSON')),
    async () => new Uint8Array(Buffer.concat([original, Buffer.from('\n')])),
    async () => new Uint8Array(modified),
    async () => new Uint8Array(new SharedArrayBuffer(354)),
    async () => { throw Error('private provider detail'); },
  ];
  for (const read of returns) {
    const written = [];
    await assert.rejects(serve(scope(true), source(sample.stdin_utf8), async line => written.push(line), port(read)), refused);
    assert.deepEqual(written.map(line => JSON.parse(line).id), [1]);
    assert.ok(written.every(line => !line.includes('healthmd.direct_readiness')));
  }
  assert.equal(getterEffects, 0);
});

test('native byte ownership uses intrinsic slots without caller length/buffer accessors', async () => {
  const sample = fixture.cases[0];
  const bytes = new Uint8Array(Buffer.from(sample.native_status_utf8));
  let getters = 0;
  for (const key of ['length', 'byteLength', 'buffer']) {
    Object.defineProperty(bytes, key, { get() { getters++; assert.fail('caller byte accessor'); } });
  }
  const output = [];
  await serve(scope(true), source(sample.stdin_utf8), async line => output.push(line), port(async () => bytes));
  assert.equal(output.join(''), sample.stdout_utf8);
  assert.equal(getters, 0);
});

test('initialization/authorization/arguments gate the port and repeated admitted reads remain outside scope', async () => {
  const original = frames(fixture.cases[0]);
  const valid = original[2];
  const variants = [
    [valid], [original[0], valid],
    [original[0], original[1], { ...valid, params: { name: 'healthmd_status', arguments: {} } }],
    [{ ...original[0], params: { ...original[0].params, capabilities: { extensions: {
      'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
    } } } }, original[1]],
  ];
  let reads = 0;
  const native = port(async () => { reads++; return new Uint8Array(Buffer.from(fixture.cases[0].native_status_utf8)); });
  for (const rows of variants) {
    await assert.rejects(serve(scope(true), source(encode(rows)), async () => {}, native), refused);
    assert.equal(reads, 0);
  }
  for (const hasRead of [true, false]) {
    const output = [];
    await serve(scope(hasRead), source(encode([original[0], original[1], original[3], original[4]])),
      async line => output.push(line), native);
    assert.equal(reads, 0);
    assert.deepEqual(output.slice(1).map(line => JSON.parse(line).error.code), hasRead ? [-32602, -32602] : [-32003, -32003]);
  }
  const output = [];
  await assert.rejects(serve(scope(true), source(encode([
    original[0], original[1], valid, { ...valid, id: 6 },
  ])), async line => output.push(line), native), refused);
  assert.equal(reads, 1);
  assert.deepEqual(output.map(line => JSON.parse(line).id), [1, 2]);
});

test('old metrics and Apps factories retain exact actual native outputs and reject doctor marker', async () => {
  for (const [file, factory, route] of [
    ['mcp-local-direct-metrics-native-v1.json', serveSyntheticLocalDirectMetrics, 'local_direct_mcp_metrics'],
    ['mcp-local-direct-apps-metadata-native-v1.json', serveSyntheticLocalDirectAppsMetadata, 'local_direct_mcp_apps_metadata'],
  ]) {
    const prior = JSON.parse(readFileSync(new URL('./fixtures/' + file, import.meta.url)));
    for (const sample of prior.cases) {
      const output = [];
      await factory(Object.freeze({ version: 1, route, hasRead: sample.has_read ?? true }),
        source(sample.stdin_utf8), async line => output.push(line));
      assert.equal(output.join(''), sample.stdout_utf8);
    }
  }
  for (const factory of [serveSyntheticLocalDirectMetrics, serveSyntheticLocalDirectCapabilities, serveSyntheticLocalDirectAppsMetadata]) {
    await assert.rejects(factory(scope(true), source(''), async () => {}), refused);
  }
});
