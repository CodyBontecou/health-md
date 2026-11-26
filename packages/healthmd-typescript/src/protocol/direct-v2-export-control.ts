import { exactScalars } from '../encoding/numbers.js';
import { label, type Fields } from './direct-v2-json-shape.js';

const maximumBytes = 64n * 1024n ** 3n;
const jobStates = new Set([
  'queued', 'connecting', 'sent', 'accepted', 'preparing', 'transferring', 'paused',
  'awaiting_peer_acknowledgement', 'cancellation_pending', 'completed', 'failed', 'cancelled',
]);

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function count(value: unknown, maximum: bigint): bigint | undefined {
  const parsed = typeof value === 'string' ? exactScalars.parseU64(value) : undefined;
  return parsed !== undefined && parsed <= maximum ? parsed : undefined;
}

function frontier(value: unknown) {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const [state, partitions, bytes] = value;
  const partitionCount = count(partitions, 16_384n);
  const byteCount = count(bytes, maximumBytes);
  return typeof state === 'string' && jobStates.has(state) && partitionCount !== undefined && byteCount !== undefined
    ? { state, partitionCount, byteCount } : undefined;
}

/** Compare the native save after an authenticated progress or rejection frame. */
export function matchesDirectV2ExportControl(
  kind: 'export_progress' | 'export_rejected', job: string, payload: Fields | undefined, observation: unknown,
): boolean {
  const facts = object(observation);
  const before = frontier(facts?.before);
  const after = frontier(facts?.after);
  if (facts?.job !== job || !before || !after || before.partitionCount !== after.partitionCount) return false;

  if (kind === 'export_progress') {
    const amount = payload?.get('committed_bytes');
    const announced = count(amount?.kind === 'number' ? amount.lexeme : undefined, maximumBytes);
    if (announced === undefined) return false;
    return before.state === after.state && after.byteCount === (announced > before.byteCount ? announced : before.byteCount);
  }

  const code = label(payload, 'code');
  const retryable = payload?.get('retryable');
  const failure = object(facts.failure);
  return before.state !== 'awaiting_peer_acknowledgement' && before.state !== 'completed' &&
    before.byteCount === after.byteCount && after.state === (code === 'cancelled' ? 'cancelled' : 'failed') &&
    !!failure && failure.job === (label(payload, 'job_id') ?? null) && failure.code === code &&
    failure.phase === label(payload, 'phase') && retryable?.kind === 'boolean' &&
    failure.retryable === retryable.value && failure.sanitized === true;
}
