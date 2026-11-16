import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createShadowTestPorts } from './helpers/shadow-ports.mjs';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const descriptor = bytes => ({ byteCountDecimal: String(bytes.length), sha256: digest(bytes) });
const code = expected => error => error.code === expected && error.message === expected;

test('native SHA256 streaming uses opaque session-owned handles and terminal finish/discard', async () => {
  const a = createShadowTestPorts(); const b = createShadowTestPorts();
  const h = await a.ports.sha256.create(); const other = await a.ports.sha256.create();
  assert.match(h, /^sha256:[a-f0-9]{64}$/); assert.notEqual(h, other);
  await assert.rejects(b.ports.sha256.update(h, new Uint8Array()), code('host_sequence_invalid'));
  const bytes = Uint8Array.from([1, 2, 3]); await a.ports.sha256.update(h, bytes); bytes.fill(9);
  await a.ports.sha256.update(h, Uint8Array.from([4]));
  assert.equal(await a.ports.sha256.finish(h), digest(Uint8Array.from([1, 2, 3, 4])));
  await assert.rejects(a.ports.sha256.finish(h), code('host_sequence_invalid'));
  await a.ports.sha256.discard(other);
  await assert.rejects(a.ports.sha256.discard(other), code('host_sequence_invalid'));
  await a.dispose(); await b.dispose();
});

test('spool exact offsets, seal descriptor, defensive copies and bounded multi-chunk reads', async () => {
  const host = createShadowTestPorts(); const { spool } = host.ports;
  const bytes = Uint8Array.from({ length: 65536 }, (_, i) => i % 251);
  const tail = Buffer.from([7, 8, 9]); const expected = Buffer.concat([bytes, tail]);
  const h = await spool.begin('artifact', String(expected.length)); assert.match(h, /^spool:[a-f0-9]{64}$/);
  await spool.append(h, '0', bytes); bytes.fill(0);
  await spool.append(h, '65536', tail); tail.fill(0);
  await assert.rejects(spool.read(h, '0', 1), code('host_sequence_invalid'));
  await assert.rejects(spool.seal(h, { ...descriptor(expected), byteCountDecimal: '65538' }), code('host_sequence_invalid'));
  await assert.rejects(spool.seal(h, { ...descriptor(expected), sha256: '0'.repeat(64) }), code('host_digest_mismatch'));
  assert.equal(host.inspection().spools[0].sealed, false);
  await spool.seal(h, descriptor(expected));
  const read = await spool.read(h, '65534', 65536); assert.deepEqual(Buffer.from(read), expected.subarray(65534));
  read.fill(42); assert.deepEqual(Buffer.from(await spool.read(h, '65534', 5)), expected.subarray(65534));
  assert.equal((await spool.read(h, String(expected.length), 1)).length, 0);
  await assert.rejects(spool.append(h, String(expected.length), new Uint8Array()), code('host_sequence_invalid'));
  await assert.rejects(spool.seal(h, descriptor(expected)), code('host_sequence_invalid'));
  for (const maximum of [0, -1, 65537, 1.5, NaN, Infinity]) await assert.rejects(spool.read(h, '0', maximum), code('host_limit_exceeded'));
  await assert.rejects(spool.read(h, String(expected.length + 1), 1), code('host_sequence_invalid'));
  await spool.drop(h); assert.equal(host.inspection().totalBytes, 0);
  await assert.rejects(spool.read(h, '0', 1), code('host_sequence_invalid'));
  await host.dispose();
});

test('canonical decimal, purpose and configured size limits reject without mutation', async () => {
  const host = createShadowTestPorts({ limits: { artifactBytes: 4, semanticResultBytes: 6, totalArtifactBytes: 5, nativeSpoolBytes: 7 } });
  const { spool } = host.ports;
  for (const raw of ['-0', '-1', '+1', '01', '1.0', '1e0', ' 1', '1\n', '', 1]) await assert.rejects(spool.begin('artifact', raw), code('host_sequence_invalid'));
  await assert.rejects(spool.begin('artifact', '9007199254740992'), code('host_limit_exceeded'));
  await assert.rejects(spool.begin('unknown', '1'), code('host_scope_unsupported'));
  await assert.rejects(spool.begin('artifact', '5'), code('host_limit_exceeded'));
  await assert.rejects(spool.begin('semantic_result', '7'), code('host_limit_exceeded'));
  const a = await spool.begin('artifact', '4'); const b = await spool.begin('artifact', '4'); const s = await spool.begin('semantic_result', '6');
  await spool.append(a, '0', Uint8Array.from([1, 2, 3]));
  const snapshot = host.inspection();
  await assert.rejects(spool.append(a, '0', Uint8Array.from([4])), code('host_sequence_invalid'));
  await assert.rejects(spool.append(a, '03', Uint8Array.from([4])), code('host_sequence_invalid'));
  await assert.rejects(spool.append(a, '3', Uint8Array.from([4, 5])), code('host_limit_exceeded'));
  await assert.rejects(spool.append(a, '3', new Uint8Array(65537)), code('host_limit_exceeded'));
  assert.deepEqual(host.inspection(), snapshot);
  await spool.append(b, '0', Uint8Array.from([4, 5]));
  await assert.rejects(spool.append(b, '2', Uint8Array.from([6])), code('host_limit_exceeded'));
  await spool.append(s, '0', Uint8Array.from([6, 7]));
  const full = host.inspection();
  await assert.rejects(spool.append(s, '2', Uint8Array.from([8])), code('host_limit_exceeded')); assert.deepEqual(host.inspection(), full);
  await spool.drop(a); await spool.append(s, '2', Uint8Array.from([8, 9, 10]));
  assert.equal(host.inspection().totalBytes, 7); await host.dispose();
  for (const limits of [{ artifactBytes: 8388609 }, { nativeSpoolBytes: -1 }, { unknown: 1 }, { toString: 1 }, { artifactBytes: 1.5 }]) assert.throws(() => createShadowTestPorts({ limits }), code('host_limit_exceeded'));
});

test('foreign/stale handle isolation, zero-length sealed output, disposal and actual asynchronous tick', async () => {
  const a = createShadowTestPorts(); const b = createShadowTestPorts();
  const h = await a.ports.spool.begin('semantic_result', '0'); const sha = await a.ports.sha256.create();
  for (const invoke of [() => b.ports.spool.append(h, '0', new Uint8Array()), () => b.ports.spool.drop(h), () => a.ports.spool.drop(sha), () => a.ports.sha256.finish(h)]) await assert.rejects(invoke(), code('host_sequence_invalid'));
  await a.ports.spool.append(h, '0', new Uint8Array()); await a.ports.spool.seal(h, descriptor(new Uint8Array()));
  assert.equal((await a.ports.spool.read(h, '0', 1)).length, 0);
  let ticked = false; const tick = a.ports.yieldToHost().then(() => { ticked = true; });
  await Promise.resolve(); assert.equal(ticked, false); await tick; assert.equal(ticked, true);
  const other = await b.ports.spool.begin('artifact', '1'); await b.ports.spool.append(other, '0', Uint8Array.from([1]));
  await a.dispose(); await a.dispose(); assert.deepEqual(a.inspection(), { disposed: true, totalBytes: 0, artifactBytes: 0, hashCount: 0, spools: [] });
  await assert.rejects(a.ports.sha256.create(), code('host_disposed')); await assert.rejects(a.ports.spool.drop(h), code('host_disposed')); await assert.rejects(a.ports.yieldToHost(), code('host_disposed'));
  assert.equal(b.inspection().totalBytes, 1); await b.dispose();
});

test('default payload ceilings and SHA chunk failures are exact and atomic', async () => {
  const host = createShadowTestPorts(); const { spool, sha256 } = host.ports;
  for (const [purpose, maximum] of [['artifact', 8388608], ['semantic_result', 33554432]]) {
    const id = await spool.begin(purpose, String(maximum));
    await assert.rejects(spool.begin(purpose, String(maximum + 1)), code('host_limit_exceeded'));
    await spool.drop(id);
  }
  const id = await sha256.create();
  await assert.rejects(sha256.update(id, new Uint8Array(65537)), code('host_limit_exceeded'));
  await assert.rejects(sha256.update(id, [1]), code('host_sequence_invalid'));
  assert.equal(await sha256.finish(id), digest(new Uint8Array()));
  await host.dispose();
});
