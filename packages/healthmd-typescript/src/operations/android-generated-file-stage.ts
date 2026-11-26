import type { ByteSink } from '../encoding/types.js';
import { mergeDirectGeneratedMarkdown } from '../render/direct-generated-markdown.js';

const maximumStageBytes = 64 * 1024 ** 3;
const maximumChunkBytes = 64 * 1024;
const maximumMergeBytes = 64 * 1024 ** 2;

export interface AndroidGeneratedStageInput {
  // The private legacy mode means native already admitted the unscoped note fallback.
  readonly mode: 'append' | 'overwrite' | 'merge_markdown' | 'legacy_preserving_preamble';
  readonly existingBytes: number | null;
  readonly sourceBytes: number;
}

export interface AndroidGeneratedStagePorts extends ByteSink {
  existing(): AsyncIterable<Uint8Array>;
  source(): AsyncIterable<Uint8Array>;
  yieldToHost(): Promise<void>;
  decodeUtf8(bytes: Uint8Array): string | undefined;
  encodeUtf8(text: string): Uint8Array;
}

function validLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximumStageBytes;
}

async function* exactChunks(stream: AsyncIterable<Uint8Array>, count: number, ports: AndroidGeneratedStagePorts) {
  let remaining = count;
  for await (const chunk of stream) {
    if (chunk.byteLength === 0 || chunk.byteLength > maximumChunkBytes || chunk.byteLength > remaining) {
      throw Error('invalid_generated_stage_stream');
    }
    remaining -= chunk.byteLength;
    await ports.yieldToHost();
    yield chunk;
  }
  if (remaining !== 0) throw Error('invalid_generated_stage_stream');
}

async function readMarkdown(stream: AsyncIterable<Uint8Array>, count: number, ports: AndroidGeneratedStagePorts) {
  const bytes = new Uint8Array(count);
  let offset = 0;
  for await (const chunk of exactChunks(stream, count, ports)) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = ports.decodeUtf8(bytes);
  if (text === undefined) throw Error('invalid_generated_stage_utf8');
  return text;
}

/** Stream an Android Direct stage to unpublished scratch storage. Discard it on failure. */
export async function writeAndroidGeneratedFileStage(
  input: AndroidGeneratedStageInput,
  ports: AndroidGeneratedStagePorts,
): Promise<number> {
  const { mode, existingBytes, sourceBytes } = input;
  const preservePreamble = mode === 'legacy_preserving_preamble';
  if (Object.keys(input).length !== 3 ||
      (mode !== 'append' && mode !== 'overwrite' && mode !== 'merge_markdown' && !preservePreamble) ||
      (existingBytes !== null && !validLength(existingBytes)) || !validLength(sourceBytes)) {
    throw Error('invalid_generated_stage_input');
  }
  const priorBytes = mode === 'overwrite' ? null : existingBytes;
  if (!preservePreamble && priorBytes !== null && priorBytes > sourceBytes) {
    throw Error('generated_stage_amplification');
  }
  const separatorBytes = mode === 'append' && priorBytes !== null ? 1 : 0;
  const limit = sourceBytes + (priorBytes ?? 0) + separatorBytes + (preservePreamble ? 1024 : 0);
  if (limit > maximumStageBytes) throw Error('generated_stage_too_large');
  if (preservePreamble || mode === 'merge_markdown' && priorBytes !== null) {
    if ((priorBytes ?? 0) > maximumMergeBytes || sourceBytes > maximumMergeBytes) {
      throw Error('generated_stage_merge_too_large');
    }
    const previous = priorBytes === null ? '' : await readMarkdown(ports.existing(), priorBytes, ports);
    const incoming = await readMarkdown(ports.source(), sourceBytes, ports);
    await ports.yieldToHost();
    const text = preservePreamble && previous === '' ? incoming :
      mergeDirectGeneratedMarkdown(previous, incoming, preservePreamble);
    const merged = ports.encodeUtf8(text);
    if (merged.byteLength > limit) throw Error('generated_stage_too_large');
    for (let offset = 0; offset < merged.byteLength; offset += maximumChunkBytes) {
      await ports.yieldToHost();
      await ports.write(merged.subarray(offset, offset + maximumChunkBytes));
    }
    return merged.byteLength;
  }
  if (mode === 'append' && priorBytes !== null) {
    for await (const chunk of exactChunks(ports.existing(), priorBytes, ports)) await ports.write(chunk);
    await ports.yieldToHost();
    await ports.write(Uint8Array.of(10));
  }
  for await (const chunk of exactChunks(ports.source(), sourceBytes, ports)) await ports.write(chunk);
  return limit;
}
