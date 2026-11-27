import { createAndroidAnalyticalV5SdkSemanticSession, SemanticFailure } from '../domain/android-frozen-sdk.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { CancellationProbe } from './android-frozen-daily-shadow.types.js';

const configurationLength = 1954;
const resultLengthByBatchLength = new Map([
  [77_736, 41_564], [77_735, 41_563],
  [77_733, 41_564], [77_732, 41_563],
]);

/**
 * Produce the canonical semantic result from the native SDK facts. The bounded
 * comparison admits one captured daily batch and publishes only a complete result.
 */
export async function computeAndroidV5RichSemanticResult(
  configuration: Uint8Array,
  batch: Uint8Array,
  cancellation: CancellationProbe,
  yieldToHost: () => Promise<void>,
): Promise<Uint8Array | null> {
  if (cancellation.isCancelled()) return null;
  const resultLength = resultLengthByBatchLength.get(batch.byteLength);
  if (configuration.byteLength !== configurationLength || resultLength === undefined) {
    throw new SemanticFailure('host_scope_unsupported');
  }
  return computeAndroidV5SemanticResultWithLength(configuration, batch, resultLength, cancellation, yieldToHost);
}

export async function computeAndroidV5SemanticResultWithLength(
  configuration: Uint8Array, batch: Uint8Array, resultLength: number,
  cancellation: CancellationProbe, yieldToHost: () => Promise<void>,
): Promise<Uint8Array | null> {
  if (!Number.isSafeInteger(resultLength) || resultLength < 1 || resultLength > 65_536) {
    if (cancellation.isCancelled()) return null;
    throw new SemanticFailure('host_scope_unsupported');
  }
  return reduceAndroidV5Semantic(configuration, batch, cancellation, yieldToHost, resultLength, resultLength);
}

/** Produce one complete bounded result without requiring an incumbent result length. */
export function computeAndroidV5PreviewSemanticResult(
  configuration: Uint8Array, batch: Uint8Array, cancellation: CancellationProbe, yieldToHost: () => Promise<void>,
): Promise<Uint8Array | null> {
  return reduceAndroidV5Semantic(configuration, batch, cancellation, yieldToHost, 65_536);
}

async function reduceAndroidV5Semantic(
  configuration: Uint8Array, batch: Uint8Array, cancellation: CancellationProbe, yieldToHost: () => Promise<void>,
  capacity: number, expectedLength?: number,
): Promise<Uint8Array | null> {
  if (cancellation.isCancelled()) return null;
  // The parser yields. Retain both snapshots before giving control to the host.
  const ownedBatch = new Uint8Array(batch);
  const session = await createAndroidAnalyticalV5SdkSemanticSession(configuration, {
    json: losslessJson, scalars: exactScalars, yieldToHost,
  });
  const value = await session.processBatch(ownedBatch, cancellation);
  if (cancellation.isCancelled()) return null;
  const state = value.kind === 'object'
    ? value.entries.find(entry => entry.key === 'state')?.value
    : undefined;
  if (state?.kind !== 'string' || state.value !== 'completed') {
    throw new SemanticFailure('host_scope_unsupported');
  }

  const result = new Uint8Array(capacity);
  let position = 0;
  // The canonical writer has no cancel return value. Throw locally to stop it
  // without exposing the partially written buffer.
  const cancelled = new Error('semantic comparison cancelled');
  const requireActive = () => {
    if (cancellation.isCancelled()) throw cancelled;
  };
  try {
    await losslessJson.writeCanonical(value, {
      async write(chunk) {
        requireActive();
        if (position + chunk.length > result.length) throw new SemanticFailure('host_scope_unsupported');
        result.set(chunk, position);
        position += chunk.length;
      },
    }, async () => {
      await yieldToHost();
      requireActive();
    });
    requireActive();
  } catch (error) {
    if (error === cancelled) return null;
    throw error;
  }
  if (expectedLength !== undefined && position !== expectedLength) throw new SemanticFailure('host_scope_unsupported');
  return position === result.length ? result : result.slice(0, position);
}
