import { createHash } from 'node:crypto';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { writeAndroidGeneratedFileStage } from '../../operations/android-generated-file-stage.js';

export async function replayGeneratedFileStage(input, receive) {
  async function* chunks() {
    for (;;) {
      const frame = await receive();
      if (Object.keys(frame).length !== 1) throw Error('invalid generated stage frame');
      if (frame.end === true) return;
      yield decodePrivateBase64(frame.chunk, 65_536);
    }
  }
  const digest = createHash('sha256');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const encoder = new TextEncoder();
  const stageBytes = await writeAndroidGeneratedFileStage(input, {
    existing: chunks,
    source: chunks,
    async write(bytes) { digest.update(bytes); },
    decodeUtf8: bytes => decoder.decode(bytes),
    encodeUtf8: text => encoder.encode(text),
    async yieldToHost() {},
  });
  return { stageBytes, stageSha256: digest.digest('hex') };
}
