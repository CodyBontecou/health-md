import { createAndroidFrozenSdkSemanticSession, SemanticFailure } from '../domain/android-frozen-sdk.js';
import type { AndroidFrozenSdkSemanticSession } from '../domain/android-frozen-sdk.types.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { createAndroidFrozenV4Renderer, RenderFailure } from '../render/android-frozen-v4.js';
import type { AndroidFrozenV4Renderer, ShadowFinishedPlan } from '../render/android-frozen-v4.types.js';
import {
  DAILY_SHADOW_CHUNK_BYTES, DAILY_SHADOW_LIMITS,
  type AndroidDailyShadowPorts, type AndroidFrozenDailyShadowSession, type AndroidFrozenApiShadowSession, type AndroidFrozenAppendShadowSession, type AndroidFrozenDirectUpdateShadowSession, type ShadowArtifactWriteMode,
  type ByteDescriptor, type Sha256Handle, type ShadowHostErrorCode, type SpoolHandle,
} from './android-frozen-daily-shadow.types.js';

const messages: Readonly<Record<ShadowHostErrorCode, string>> = Object.freeze({
  host_scope_unsupported: 'shadow operation is unsupported',
  host_sequence_invalid: 'shadow input sequence is invalid',
  host_limit_exceeded: 'shadow operation exceeds a limit',
  host_digest_mismatch: 'shadow input digest does not match',
  host_busy: 'shadow operation is busy',
  host_disposed: 'shadow operation is disposed',
  host_cancelled: 'shadow operation is cancelled',
  host_unavailable: 'shadow host is unavailable',
  host_output_invalid: 'shadow output is invalid',
});
export class ShadowHostFailure extends Error {
  constructor(readonly code: ShadowHostErrorCode) {
    super(messages[code]); this.name = 'ShadowHostFailure';
  }
}
function fail(code: ShadowHostErrorCode): never { throw new ShadowHostFailure(code); }
interface StoredResult { readonly value: JsonValue; readonly storage: SpoolHandle; readonly descriptor: ByteDescriptor }
function field(value: JsonValue, key: string): JsonValue | undefined {
  if (value.kind !== 'object') return undefined;
  return value.entries.find(entry => entry.key === key)?.value;
}
function canonicalOffset(value: string): number {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value)) fail('host_sequence_invalid');
  const offset = Number(value);
  if (!Number.isSafeInteger(offset)) fail('host_sequence_invalid');
  return offset;
}
function readBounds(offsetDecimal: string, maximumBytes: number, descriptor: ByteDescriptor): void {
  const offset = canonicalOffset(offsetDecimal);
  if (!Number.isInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > DAILY_SHADOW_CHUNK_BYTES ||
      offset > canonicalOffset(descriptor.byteCountDecimal)) fail('host_sequence_invalid');
}

/** Private ephemeral candidate. It has no export destination, persisted pin or SDK authority. */
class PortFailure extends Error {}
export function createAndroidFrozenDailyShadowSession(nativePorts: AndroidDailyShadowPorts): AndroidFrozenDailyShadowSession {
  return createShadowSession(nativePorts, 'local_overwrite');
}

/** Separate ephemeral API candidate; no endpoint, credentials or persisted engine authority. */
export function createAndroidFrozenApiShadowSession(nativePorts: AndroidDailyShadowPorts): AndroidFrozenApiShadowSession {
  return createShadowSession(nativePorts, 'api_v1');
}

/** @internal Ephemeral append candidate, used only by the closed controller. */
export function createAndroidFrozenDailyAppendShadowSession(nativePorts: AndroidDailyShadowPorts): AndroidFrozenAppendShadowSession {
  return createShadowSession(nativePorts, 'local_append');
}

/** @internal Direct UPDATE candidate, used only by the closed controller. */
export function createAndroidFrozenDailyDirectUpdateShadowSession(nativePorts: AndroidDailyShadowPorts): AndroidFrozenDirectUpdateShadowSession {
  return createShadowSession(nativePorts, 'local_direct_update');
}

/** @internal Single weight-entry overwrite observation; native still owns presentation and staging. */
export function createAndroidFrozenWeightEntryShadowSession(nativePorts: AndroidDailyShadowPorts): AndroidFrozenDailyShadowSession {
  return createShadowSession(nativePorts, 'local_weight_entry');
}

function createShadowSession(nativePorts: AndroidDailyShadowPorts, operation: 'local_overwrite' | 'local_weight_entry'): AndroidFrozenDailyShadowSession;
function createShadowSession(nativePorts: AndroidDailyShadowPorts, operation: 'local_direct_update'): AndroidFrozenDirectUpdateShadowSession;
function createShadowSession(nativePorts: AndroidDailyShadowPorts, operation: 'local_append'): AndroidFrozenAppendShadowSession;
function createShadowSession(nativePorts: AndroidDailyShadowPorts, operation: 'api_v1'): AndroidFrozenApiShadowSession;
function createShadowSession(nativePorts: AndroidDailyShadowPorts, operation: 'local_overwrite' | 'local_append' | 'local_direct_update' | 'local_weight_entry' | 'api_v1'): AndroidFrozenDailyShadowSession<ShadowArtifactWriteMode> {
  // Callback failures must never impersonate retryable domain or host admission errors.
  async function callback<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); } catch { throw new PortFailure(); }
  }
  const ports: AndroidDailyShadowPorts = {
    sha256: {
      create: () => callback(() => nativePorts.sha256.create()),
      update: (handle, bytes) => callback(() => nativePorts.sha256.update(handle, bytes)),
      finish: handle => callback(() => nativePorts.sha256.finish(handle)),
      discard: handle => callback(() => nativePorts.sha256.discard(handle)),
    },
    spool: {
      begin: (purpose, maximum) => callback(() => nativePorts.spool.begin(purpose, maximum)),
      append: (handle, offset, bytes) => callback(() => nativePorts.spool.append(handle, offset, bytes)),
      seal: (handle, descriptor) => callback(() => nativePorts.spool.seal(handle, descriptor)),
      read: (handle, offset, maximum) => callback(() => nativePorts.spool.read(handle, offset, maximum)),
      drop: handle => callback(() => nativePorts.spool.drop(handle)),
    },
    yieldToHost: () => callback(() => nativePorts.yieldToHost()),
  };
  let semantic: AndroidFrozenSdkSemanticSession | undefined;
  let latest: StoredResult | undefined;
  let renderer: AndroidFrozenV4Renderer | undefined;
  let plan: ShadowFinishedPlan | undefined;
  let calendarTimeZone: string | undefined;
  let completed = false;
  let cancelled = false;
  let disposed = false;
  let busy = false;
  // Ownership is retained even across a failed callback so cleanup never targets another session.
  const spools = new Set<SpoolHandle>();
  const hashes = new Set<Sha256Handle>();
  const probe = { isCancelled: () => cancelled };
  const yieldToHost = () => ports.yieldToHost();

  async function cleanup(): Promise<boolean> {
    disposed = true;
    let released = true;
    // Retain failed capabilities for a later disposal retry; still attempt every owned item.
    if (renderer) {
      try { await renderer.dispose(); renderer = undefined; } catch { released = false; }
    }
    for (const hash of hashes) {
      try { await ports.sha256.discard(hash); hashes.delete(hash); } catch { released = false; }
    }
    for (const spool of spools) {
      try { await ports.spool.drop(spool); spools.delete(spool); } catch { released = false; }
    }
    latest = undefined; semantic = undefined; plan = undefined;
    return released;
  }
  async function run<T>(action: () => Promise<T>): Promise<T> {
    if (disposed) fail('host_disposed');
    if (busy) fail('host_busy');
    busy = true;
    try { return await action(); }
    catch (error) {
      if (error instanceof SemanticFailure || error instanceof RenderFailure || error instanceof ShadowHostFailure) throw error;
      // Once domain progress and host persistence can disagree, this runtime cannot be retried.
      await cleanup();
      throw new ShadowHostFailure('host_unavailable');
    } finally { busy = false; }
  }
  async function store(value: JsonValue): Promise<StoredResult> {
    const storage = await ports.spool.begin('semantic_result', String(DAILY_SHADOW_LIMITS.semanticResultBytes));
    spools.add(storage);
    const hash = await ports.sha256.create(); hashes.add(hash);
    let length = 0;
    await losslessJson.writeCanonical(value, { async write(bytes) {
      if (bytes.length > DAILY_SHADOW_CHUNK_BYTES || length + bytes.length > DAILY_SHADOW_LIMITS.semanticResultBytes) {
        // This is an internal invariant failure after accepted domain progress, never a retryable input error.
        throw new Error('invalid output bounds');
      }
      await ports.spool.append(storage, String(length), bytes);
      await ports.sha256.update(hash, bytes);
      length += bytes.length;
    } }, yieldToHost);
    const digest = await ports.sha256.finish(hash);
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('invalid digest');
    hashes.delete(hash);
    const descriptor = Object.freeze({ byteCountDecimal: String(length), sha256: digest });
    await ports.spool.seal(storage, descriptor);
    return { value, storage, descriptor };
  }
  async function read(storage: SpoolHandle, offsetDecimal: string, maximumBytes: number, descriptor: ByteDescriptor): Promise<Uint8Array> {
    readBounds(offsetDecimal, maximumBytes, descriptor);
    const value = await ports.spool.read(storage, offsetDecimal, maximumBytes);
    const expected = Math.min(maximumBytes, canonicalOffset(descriptor.byteCountDecimal) - canonicalOffset(offsetDecimal));
    if (!(value instanceof Uint8Array) || value.byteLength !== expected) throw new Error('invalid staged read');
    return new Uint8Array(value);
  }
  return {
    acceptSemanticConfiguration(bytes) {
      const owned = bytes.byteLength > DAILY_SHADOW_LIMITS.semanticConfigurationBytes ? bytes : new Uint8Array(bytes);
      return run(async () => {
        if (semantic || renderer || plan) fail('host_sequence_invalid');
        const candidate = await createAndroidFrozenSdkSemanticSession(owned, { json: losslessJson, scalars: exactScalars, yieldToHost });
        const parsed = await losslessJson.parse(owned, { maximumBytes: DAILY_SHADOW_LIMITS.semanticConfigurationBytes, yieldToHost });
        const zone = parsed.ok ? field(parsed.value, 'calendar_time_zone') : undefined;
        if (zone?.kind !== 'string') throw new Error('invalid accepted configuration');
        calendarTimeZone = zone.value; semantic = candidate;
      });
    },
    processSemanticBatch(bytes) {
      // Preserve the domain's oversize-buffer precedence without copying an unbounded input.
      const owned = bytes.byteLength > DAILY_SHADOW_LIMITS.semanticBatchBytes ? bytes : new Uint8Array(bytes);
      return run(async () => {
        if (!semantic || renderer || plan) fail('host_sequence_invalid');
        const value = await semantic.processBatch(owned, probe);
        const state = field(value, 'state'); const next = field(value, 'next_batch_index');
        if (state?.kind !== 'string' || !['processing', 'completed', 'cancelled'].includes(state.value) || next?.kind !== 'number') {
          throw new Error('invalid semantic output');
        }
        const nextBatchIndex = Number(next.lexeme);
        if (!Number.isInteger(nextBatchIndex) || nextBatchIndex < 0 || nextBatchIndex > 0xffff_ffff) throw new Error('invalid frontier');
        const stored = await store(value);
        const previous = latest; latest = stored;
        completed = state.value === 'completed';
        if (previous) { await ports.spool.drop(previous.storage); spools.delete(previous.storage); }
        return Object.freeze({ state: state.value as 'processing' | 'completed' | 'cancelled', nextBatchIndex, result: stored.descriptor });
      });
    },
    semanticResultDescriptor() { return run(async () => { if (!latest) fail('host_sequence_invalid'); return latest.descriptor; }); },
    readSemanticResult(offsetDecimal, maximumBytes) { return run(async () => {
      if (!latest) fail('host_sequence_invalid');
      return read(latest.storage, offsetDecimal, maximumBytes, latest.descriptor);
    }); },
    acceptRenderConfiguration(bytes) {
      const owned = bytes.byteLength > DAILY_SHADOW_LIMITS.renderConfigurationBytes ? bytes : new Uint8Array(bytes);
      return run(async () => {
        if (!completed || !latest || calendarTimeZone === undefined || renderer || plan) fail('host_sequence_invalid');
        if (cancelled) fail('host_cancelled');
        renderer = await createAndroidFrozenV4Renderer(owned, { value: latest.value, descriptor: latest.descriptor, calendarTimeZone }, {
          json: losslessJson, scalars: exactScalars, ports, operation,
        });
      });
    },
    processRenderBatch(bytes) {
      const owned = bytes.byteLength > DAILY_SHADOW_LIMITS.renderBatchBytes ? bytes : new Uint8Array(bytes);
      return run(async () => {
        if (!renderer || plan) fail('host_sequence_invalid');
        const receipt = await renderer.processBatch(owned, probe);
        return Object.freeze({ nextBatchIndex: receipt.nextBatchIndex, finalBatchAccepted: receipt.finalBatchAccepted });
      });
    },
    finish() { return run(async () => {
      if (!renderer || plan) fail('host_sequence_invalid');
      plan = await renderer.finish(probe); return Object.freeze({ ...plan.header });
    }); },
    artifactDescriptor(index) { return run(async () => {
      if (!plan) fail('host_sequence_invalid');
      if (!Number.isInteger(index) || index < 0 || index >= plan.artifacts.length) fail('host_sequence_invalid');
      return Object.freeze({ ...plan.artifacts[index]!.descriptor });
    }); },
    readArtifact(index, offsetDecimal, maximumBytes) { return run(async () => {
      if (!plan || !Number.isInteger(index) || index < 0 || index >= plan.artifacts.length) fail('host_sequence_invalid');
      const item = plan.artifacts[index]!;
      return read(item.storage, offsetDecimal, maximumBytes, item.descriptor);
    }); },
    cancel() { if (!disposed && !plan) cancelled = true; },
    async dispose() {
      if (busy) fail('host_busy');
      if (disposed && !renderer && hashes.size === 0 && spools.size === 0) return;
      busy = true;
      try { if (!await cleanup()) fail('host_unavailable'); } finally { busy = false; }
    },
  };
}
