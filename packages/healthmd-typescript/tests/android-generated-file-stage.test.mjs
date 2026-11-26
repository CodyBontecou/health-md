import assert from 'node:assert/strict';
import test from 'node:test';
import { writeAndroidGeneratedFileStage } from '../dist/operations/android-generated-file-stage.js';

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

function streams(current, incoming) {
  const writes = [];
  const opened = [];
  return {
    writes, opened,
    async *existing() { opened.push('existing'); yield* current; },
    async *source() { opened.push('source'); yield* incoming; },
    async write(bytes) { writes.push(Buffer.from(bytes)); },
    async yieldToHost() {},
    decodeUtf8(bytes) {
      try { return decoder.decode(bytes); } catch { return undefined; }
    },
    encodeUtf8(text) { return encoder.encode(text); },
  };
}

test('stages exact bytes for missing, empty and existing destinations without normalizing newlines', async () => {
  for (const [existing, previous, expected] of [
    [null, [], 'fresh'],
    [0, [], '\nfresh'],
    [3, [Buffer.from('a\r'), Buffer.from('\n')], 'a\r\n\nfresh'],
  ]) {
    const ports = streams(previous, [Buffer.from('fr'), Buffer.from('esh')]);
    assert.equal(await writeAndroidGeneratedFileStage({ mode: 'append', existingBytes: existing, sourceBytes: 5 }, ports),
      Buffer.byteLength(expected));
    assert.equal(Buffer.concat(ports.writes).toString(), expected);
    assert.deepEqual(ports.opened, existing === null ? ['source'] : ['existing', 'source']);
  }
  const overwrite = streams([Buffer.from('ignored')], [Uint8Array.of(0xff, 0)]);
  assert.equal(await writeAndroidGeneratedFileStage({ mode: 'overwrite', existingBytes: 7, sourceBytes: 2 }, overwrite), 2);
  assert.deepEqual(Buffer.concat(overwrite.writes), Buffer.from([0xff, 0]));
  assert.deepEqual(overwrite.opened, ['source']);
});

test('rejects amplification and job-size overflow before opening either stream', async () => {
  for (const [existingBytes, sourceBytes, reason] of [[4, 3, /amplification/],
    [1, 64 * 1024 ** 3, /too_large/], [1, 0.5, /invalid_generated_stage_input/]]) {
    const ports = streams([], []);
    await assert.rejects(writeAndroidGeneratedFileStage({ mode: 'append', existingBytes, sourceBytes }, ports), reason);
    assert.deepEqual(ports.opened, []);
    assert.deepEqual(ports.writes, []);
  }
});

test('refuses early EOF, extra bytes, an empty chunk and an oversized chunk', async () => {
  for (const [incoming, sourceBytes] of [[[], 1], [[Uint8Array.of(0, 1)], 1],
    [[new Uint8Array(0)], 0], [[new Uint8Array(65_537)], 65_537]]) {
    const ports = streams([], incoming);
    await assert.rejects(writeAndroidGeneratedFileStage({ mode: 'overwrite', existingBytes: null, sourceBytes }, ports),
      /invalid_generated_stage_stream/);
  }
});

test('stops on native cancellation before writing the next chunk', async () => {
  const ports = streams([Buffer.from('a')], [Buffer.from('b')]);
  let checks = 0;
  ports.yieldToHost = async () => { if (++checks === 2) throw Error('synthetic cancelled'); };
  await assert.rejects(writeAndroidGeneratedFileStage({ mode: 'append', existingBytes: 1, sourceBytes: 1 }, ports), /cancelled/);
  assert.deepEqual(ports.opened, ['existing']);
  assert.equal(Buffer.concat(ports.writes).toString(), 'a');
});

test('ordinary merge streams missing destinations and rejects malformed UTF-8 only when merging', async () => {
  const binary = Uint8Array.of(0xff);
  const missing = streams([], [binary]);
  assert.equal(await writeAndroidGeneratedFileStage({ mode: 'merge_markdown', existingBytes: null, sourceBytes: 1 }, missing), 1);
  assert.deepEqual(missing.writes, [Buffer.from(binary)]);
  const existing = streams([Uint8Array.of(0x23)], [binary]);
  await assert.rejects(writeAndroidGeneratedFileStage({ mode: 'merge_markdown', existingBytes: 1, sourceBytes: 1 }, existing),
    /invalid_generated_stage_utf8/);
  assert.deepEqual(existing.writes, []);
});

test('admits native Markdown byte bounds before opening input and checks rendered expansion', async () => {
  const tooLarge = streams([], []);
  await assert.rejects(writeAndroidGeneratedFileStage({
    mode: 'merge_markdown', existingBytes: 0, sourceBytes: 64 * 1024 ** 2 + 1,
  }, tooLarge), /generated_stage_merge_too_large/);
  assert.deepEqual(tooLarge.opened, []);
  const expanded = streams([], [Buffer.from('heading')]);
  await assert.rejects(writeAndroidGeneratedFileStage({ mode: 'merge_markdown', existingBytes: 0, sourceBytes: 7 }, expanded),
    /generated_stage_too_large/);
  assert.deepEqual(expanded.writes, []);
  const empty = streams([], [Buffer.from('heading')]);
  assert.equal(await writeAndroidGeneratedFileStage({
    mode: 'legacy_preserving_preamble', existingBytes: 0, sourceBytes: 7,
  }, empty), 7);
  assert.equal(Buffer.concat(empty.writes).toString(), 'heading');
});
