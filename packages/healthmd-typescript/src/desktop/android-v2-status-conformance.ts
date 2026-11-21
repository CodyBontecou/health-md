/** Private status projections for the bound Android v2 raw and generated-file fixtures. */
import { formatAgentDataUtcInstant, parseAgentDataGrantInstant } from '../domain/agent-data-time.js';
import { exactScalars } from '../encoding/numbers.js';
import { writeDesktopJson } from './json.js';

export interface NativeBoundAndroidV2StatusPort {
  readBoundAndroidV2Status(): Promise<unknown>;
}

export interface NativeBoundGeneratedAndroidV2StatusPort {
  readBoundGeneratedAndroidV2Status(): Promise<unknown>;
}

/** Supplied only by the qualified native owner of the retained raw status job. */
export interface NativeHostedRawAndroidV2Status extends NativeBoundAndroidV2StatusPort {
  readonly role: 'private_raw_v2_job_status';
  readonly jobId: typeof rawAndroidV2StatusJobId;
}

/** Supplied only by the qualified native owner of this generated job status. */
export interface NativeHostedGeneratedAndroidV2Status extends NativeBoundGeneratedAndroidV2StatusPort {
  readonly role: 'private_completed_generated_v2_job_status';
  readonly jobId: typeof generatedAndroidV2StatusJobId;
}

export class PrivateBoundAndroidV2StatusScope extends Error {
  constructor() {
    super('Private Android job status unavailable.');
    this.name = 'PrivateBoundAndroidV2StatusScope';
  }
}

export const rawAndroidV2StatusJobId = '01234567-89ab-4cde-8012-3456789abcee';
const rawProduct = 'android_provider_native_snapshot_v1';
export const generatedAndroidV2StatusJobId = '01234567-89ab-4cde-8012-3456789acf01';
const generatedProduct = 'generated_files_v1';
const unavailable = (): never => { throw new PrivateBoundAndroidV2StatusScope(); };

function ownData(value: unknown, keys: readonly string[]): readonly unknown[] {
  if (value === null || typeof value !== 'object') return unavailable();
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Reflect.ownKeys(value).length !== keys.length) return unavailable();
  return keys.map(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) return unavailable();
    return field.value;
  });
}

function canonicalInstant(value: unknown) {
  if (typeof value !== 'string' || value.length > 40) return unavailable();
  const parsed = parseAgentDataGrantInstant(value);
  if (!parsed || formatAgentDataUtcInstant(parsed) !== value) return unavailable();
  // The native v2 CLI uses Chrono SecondsFormat::Secs with an explicit UTC suffix.
  return { ...parsed, text: value.replace(/\.[0-9]+Z$/u, 'Z') };
}

function count(value: unknown, max: bigint): number {
  if (typeof value !== 'string' || value.length > 20) return unavailable();
  const exact = exactScalars.parseU64(value);
  if (exact === undefined || exact > max) return unavailable();
  return Number(exact); // The native job limits are below 2^53.
}

export function readBoundAndroidV2Status(port: NativeBoundAndroidV2StatusPort) {
  return readPrivateStatus(port, 'readBoundAndroidV2Status');
}

export function readBoundGeneratedAndroidV2Status(port: NativeBoundGeneratedAndroidV2StatusPort) {
  return readPrivateStatus(port, 'readBoundGeneratedAndroidV2Status');
}

export async function readHostedRawAndroidV2Status(binding: unknown, requestedJobId: string) {
  if (requestedJobId !== rawAndroidV2StatusJobId) return unavailable();
  const [role, admittedJobId, read] = ownData(binding, ['role', 'jobId', 'readBoundAndroidV2Status']);
  if (role !== 'private_raw_v2_job_status' || admittedJobId !== requestedJobId ||
      typeof read !== 'function') return unavailable();
  return readBoundAndroidV2Status({
    readBoundAndroidV2Status() { return Reflect.apply(read, binding, []); },
  });
}

export async function readHostedGeneratedAndroidV2Status(binding: unknown, requestedJobId: string) {
  if (requestedJobId !== generatedAndroidV2StatusJobId) return unavailable();
  const [role, admittedJobId, read] = ownData(binding, ['role', 'jobId', 'readBoundGeneratedAndroidV2Status']);
  if (role !== 'private_completed_generated_v2_job_status' ||
      admittedJobId !== requestedJobId || typeof read !== 'function') return unavailable();
  return readBoundGeneratedAndroidV2Status({
    readBoundGeneratedAndroidV2Status() { return Reflect.apply(read, binding, []); },
  });
}

async function readPrivateStatus(
  port: NativeBoundAndroidV2StatusPort | NativeBoundGeneratedAndroidV2StatusPort,
  method: keyof NativeBoundAndroidV2StatusPort | keyof NativeBoundGeneratedAndroidV2StatusPort,
): Promise<Readonly<{
  stdout: string; stderr: ''; exitCode: 0;
}>> {
  try {
    const [read] = ownData(port, [method]);
    if (typeof read !== 'function') return unavailable();
    const reply: unknown = Reflect.apply(read, port, []);
    if (reply === null || typeof reply !== 'object' ||
        Object.getPrototypeOf(reply) !== Promise.prototype ||
        Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) return unavailable();
    const view: unknown = await Promise.prototype.then.call(reply);
    const [version, retainedId, product, state, createdAt, updatedAt, expiresAt, committedBytes,
      committedPartitions, destination, failure] = ownData(view, [
      'version', 'jobId', 'productId', 'state', 'createdAt', 'updatedAt', 'expiresAt', 'committedBytes',
      'committedPartitions', 'destination', 'failure',
    ]);
    if (version !== 2 || failure !== null) return unavailable();
    let message: string;
    if (method === 'readBoundGeneratedAndroidV2Status') {
      if (retainedId !== generatedAndroidV2StatusJobId || product !== generatedProduct || state !== 'completed' ||
          typeof destination !== 'string' || !destination.startsWith('/') || destination.length > 512 ||
          /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(destination)) return unavailable();
      message = 'Direct export completed.';
    } else {
      if (retainedId !== rawAndroidV2StatusJobId || product !== rawProduct || destination !== null ||
          (state !== 'cancellation_pending' && state !== 'cancelled')) return unavailable();
      message = state === 'cancellation_pending'
        ? 'Direct export cancellation is pending acknowledgement.'
        : 'Direct export was cancelled.';
    }
    const created = canonicalInstant(createdAt);
    const updated = canonicalInstant(updatedAt);
    const expires = canonicalInstant(expiresAt);
    if (updated.seconds < created.seconds ||
        (updated.seconds === created.seconds && updated.nanos < created.nanos) ||
        expires.seconds !== created.seconds + 604_800n ||
        expires.nanos !== created.nanos % 1_000_000_000) return unavailable();
    let stdout = '';
    writeDesktopJson({
      application_protocol_version: 2,
      platform: 'android',
      job_id: retainedId,
      product_id: product,
      status: state,
      created_at: created.text,
      updated_at: updated.text,
      expires_at: expires.text,
      committed_partitions: count(committedPartitions, 16_384n),
      committed_bytes: count(committedBytes, 68_719_476_736n),
      message,
      destination_path: destination,
      failure: null,
      resumable: false,
    }, { stdout: { write(text) { stdout += text; } }, stderr: { write() { return unavailable(); } } });
    return Object.freeze({ stdout, stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}
