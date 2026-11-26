import type { ByteSink } from '../encoding/types.js';

const maximumStageBytes = 64 * 1024 ** 3;
const maximumChunkBytes = 64 * 1024;

export interface AndroidGeneratedStageInput {
  readonly mode: 'append' | 'overwrite';
  readonly existingBytes: number | null;
  readonly sourceBytes: number;
}

export interface AndroidGeneratedStagePorts extends ByteSink {
  existing(): AsyncIterable<Uint8Array>;
  source(): AsyncIterable<Uint8Array>;
  yieldToHost(): Promise<void>;
}

function validLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximumStageBytes;
}

async function copyExact(stream: AsyncIterable<Uint8Array>, count: number, ports: AndroidGeneratedStagePorts): Promise<void> {
  let remaining = count;
  for await (const chunk of stream) {
    if (chunk.byteLength === 0 || chunk.byteLength > maximumChunkBytes || chunk.byteLength > remaining) {
      throw Error('invalid_generated_stage_stream');
    }
    remaining -= chunk.byteLength;
    await ports.yieldToHost();
    await ports.write(chunk);
  }
  if (remaining !== 0) throw Error('invalid_generated_stage_stream');
}

/** Stream an Android Direct stage to unpublished scratch storage. Discard it on failure. */
export async function writeAndroidGeneratedFileStage(
  input: AndroidGeneratedStageInput,
  ports: AndroidGeneratedStagePorts,
): Promise<number> {
  const { mode, existingBytes, sourceBytes } = input;
  if (Object.keys(input).length !== 3 || (mode !== 'append' && mode !== 'overwrite') ||
      (existingBytes !== null && !validLength(existingBytes)) || !validLength(sourceBytes)) {
    throw Error('invalid_generated_stage_input');
  }
  const appendExisting = mode === 'append' ? existingBytes : null;
  if (appendExisting !== null && appendExisting > sourceBytes) {
    throw Error('generated_stage_amplification');
  }
  const total = sourceBytes + (appendExisting === null ? 0 : appendExisting + 1);
  if (total > maximumStageBytes) throw Error('generated_stage_too_large');
  if (appendExisting !== null) {
    await copyExact(ports.existing(), appendExisting, ports);
    await ports.yieldToHost();
    await ports.write(Uint8Array.of(10));
  }
  await copyExact(ports.source(), sourceBytes, ports);
  return total;
}
