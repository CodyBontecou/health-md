import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import { decodeUtf8 } from '../encoding/utf8.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import {
  AndroidV5RichJsonSingletonFailure, planAndroidV5NativeBoundKotlinFourFormats,
  type AndroidV5NativeSizedRichJsonCsvBinding, type AndroidV5RichJsonSingletonPorts,
} from './android-v5-rich-json-singleton-plan.js';

const frameLengths = [488, 1243, 65_536, 29_352, 41_564] as const;
const finish = '{"version":1,"op":"planBoundV5FourFormats"}';
const dispose = '{"version":1,"op":"disposeSession"}';

function base64(bytes: Uint8Array): string {
  const text = encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/');
  return text.padEnd(Math.ceil(text.length / 4) * 4, '=');
}

function decodeFrame(text: string, length: number): Uint8Array | undefined {
  if (text.length !== Math.ceil(length / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return undefined;
  const bytes = decodeBase64UrlNoPad(text.replace(/=+$/u, '').replaceAll('+', '-').replaceAll('/', '_'));
  return bytes?.length === length && base64(bytes) === text ? bytes : undefined;
}

const success = (result: unknown) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });

/** One private native-owned receipt. The host supplies custody, digests and scheduling. */
export function createV5FourFormatShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  const chunks: Uint8Array[] = [];
  let state: 'receiving' | 'running' | 'sealed' | 'disposed' = 'receiving';
  let cancelled = false;
  const stopped = new Error('host_cancelled');
  return {
    async execute(control, body) {
      if (control === dispose && body === '' && (state === 'receiving' || state === 'sealed')) {
        chunks.length = 0;
        state = 'disposed';
        return success(null);
      }
      if (state !== 'receiving') return failure('render', 'invalid_request');
      const length = frameLengths[chunks.length];
      if (length !== undefined &&
          control === JSON.stringify({ version: 1, op: 'acceptBoundV5FourFormatsPart', index: chunks.length })) {
        const bytes = decodeFrame(body, length);
        if (bytes === undefined) return failure('render', 'invalid_request');
        chunks.push(bytes);
        return success({ nextPart: chunks.length });
      }
      if (length !== undefined || control !== finish || body !== '') return failure('render', 'invalid_request');
      state = 'running';
      try {
        const text = decodeUtf8(chunks[0]!);
        if (text === undefined) return failure('render', 'invalid_request');
        let binding: AndroidV5NativeSizedRichJsonCsvBinding;
        try { binding = JSON.parse(text); } catch { return failure('render', 'invalid_request'); }
        if (JSON.stringify(binding) !== text) return failure('render', 'invalid_request');
        const renderBatch = new Uint8Array(frameLengths[2] + frameLengths[3]);
        renderBatch.set(chunks[2]!);
        renderBatch.set(chunks[3]!, frameLengths[2]);
        const result = await planAndroidV5NativeBoundKotlinFourFormats({
          sha256: ports.sha256,
          async yieldToHost() {
            await ports.yieldToHost();
            if (cancelled) throw stopped;
          },
        }, { renderConfiguration: chunks[1]!, renderBatch, semanticResult: chunks[4]! }, binding);
        if (cancelled) throw stopped;
        return success({ plan: result.plan, chunksBase64: result.artifactBytes.map(base64) });
      } catch (error) {
        if (error === stopped) return failure('host', 'host_cancelled');
        if (error instanceof AndroidV5RichJsonSingletonFailure) return failure('render', error.code);
        throw error;
      } finally {
        chunks.length = 0;
        state = 'sealed';
      }
    },
    cancel() {
      if (state === 'running') cancelled = true;
    },
  };
}
