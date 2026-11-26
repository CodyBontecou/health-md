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

export interface DirectV2ReceiptBinding {
  readonly bytes: string;
  readonly sha256: string;
}

export type DirectV2TerminalObservation = void | { readonly exportTerminal: unknown };

function receipt(value: unknown): DirectV2ReceiptBinding | undefined {
  const fields = object(value);
  return fields && typeof fields.bytes === 'string' && count(fields.bytes, maximumBytes) !== undefined &&
    typeof fields.sha256 === 'string' && fields.sha256.length === 64 && /^[a-f0-9]+$/.test(fields.sha256)
    ? { bytes: fields.bytes, sha256: fields.sha256 } : undefined;
}

export function matchesDirectV2TerminalOutcome(
  outcome: 'confirmed' | 'cancelled', job: string, observation: unknown, expected?: DirectV2ReceiptBinding,
): boolean {
  const facts = object(observation);
  const before = frontier(facts?.before);
  const after = frontier(facts?.after);
  if (facts?.job !== job || facts.outcome !== outcome || facts.receiptPreserved !== true ||
      !before || !after || before.partitionCount !== after.partitionCount || before.byteCount !== after.byteCount) return false;
  if (outcome === 'cancelled') {
    return after.state === 'cancelled' && facts.verified === null &&
      (facts.receipt === null || receipt(facts.receipt) !== undefined);
  }
  const saved = receipt(facts.receipt);
  const verified = receipt(facts.verified);
  return (before.state === 'awaiting_peer_acknowledgement' || before.state === 'completed') &&
    after.state === 'completed' && saved !== undefined && verified !== undefined &&
    saved.bytes === verified.bytes && saved.sha256 === verified.sha256 &&
    (!expected || (saved.bytes === expected.bytes && saved.sha256 === expected.sha256));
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
