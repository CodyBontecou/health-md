/** Private coexistence proof only. Native owns file validation/clock/expiry/identity. */
import { exactScalars } from '../encoding/numbers.js';
import { formatAgentDataUtcInstant, parseAgentDataGrantInstant } from '../domain/agent-data-time.js';

export interface NativeFailedV1JobStatusPort {
  /** One fixed native read, no argv, root, job ID, path or arbitrary operation. */
  loadFailedV1JobStatus(): Promise<unknown>;
}
export class PrivateFailedV1JobStatusScope extends Error {
  constructor() {
    super('Private failed job status unavailable.');
    this.name = 'PrivateFailedV1JobStatusScope';
  }
}
const unavailable = (): never => { throw new PrivateFailedV1JobStatusScope(); };
const KEYS = ['version', 'state', 'jobId', 'sessionId', 'createdAt', 'updatedAt', 'expiresAt',
  'committedBytes', 'committedPartitions', 'processedDays', 'totalDays'] as const;

function ownRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== KEYS.length || keys.some(key => typeof key !== 'string' ||
      !KEYS.some(allowed => allowed === key))) return unavailable();
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of KEYS) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) return unavailable();
    copy[key] = field.value;
  }
  return copy;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value) ||
      value === '00000000-0000-0000-0000-000000000000') return unavailable();
  return value;
}
function count(value: unknown): { readonly token: string; readonly exact: bigint } {
  // An i64 decimal is at most20 ASCII code units. Reject before any BigInt allocation.
  if (typeof value !== 'string' || value.length > 20) return unavailable();
  const exact = exactScalars.parseI64(value);
  if (exact === undefined || exact < 0n) return unavailable();
  return { token: value, exact };
}
function instant(value: unknown): { readonly millis: string; readonly seconds: bigint; readonly nanos: number } {
  if (typeof value !== 'string' || value.length > 40) return unavailable();
  // Native Chrono canonical UTC output can have a signed expanded year after
  // timezone normalization. Use the full parser, then require EXACT AutoSi output;
  // relaxed grant spellings/offsets/Unicode minus never broaden this native port.
  const parsed = parseAgentDataGrantInstant(value);
  if (!parsed || formatAgentDataUtcInstant(parsed) !== value) return unavailable();
  const base = value.replace(/\.[0-9]+Z$/u, 'Z');
  // Only bounded nanoseconds use Number arithmetic; i64 seconds/counters never do.
  const fraction = String(Math.floor((parsed.nanos % 1_000_000_000) / 1_000_000)).padStart(3, '0');
  return { millis: base.slice(0, -1) + '.' + fraction + 'Z', seconds: parsed.seconds, nanos: parsed.nanos };
}
function earlier(left: { seconds: bigint; nanos: number }, right: { seconds: bigint; nanos: number }): boolean {
  return left.seconds < right.seconds || (left.seconds === right.seconds && left.nanos < right.nanos);
}
function project(reply: unknown, expectedJobId?: string): string {
  const view = ownRecord(reply);
  if (view.version !== 1 || view.state !== 'failed') return unavailable();
  const id = uuid(view.jobId), session = uuid(view.sessionId);
  if (id === session || (expectedJobId !== undefined && expectedJobId !== id)) return unavailable();
  const created = instant(view.createdAt), updated = instant(view.updatedAt), expires = instant(view.expiresAt);
  // Exact source JobRecord::validate / JOB_LIFETIME_SECONDS. Chrono positive
  // checked_add_signed escapes a leap second by subtracting its extra1e9 nanos.
  if (earlier(updated, created) || expires.seconds !== created.seconds + 604_800n ||
      expires.nanos !== created.nanos % 1_000_000_000) return unavailable();
  const bytes = count(view.committedBytes), partitions = count(view.committedPartitions), processed = count(view.processedDays);
  const total = view.totalDays === null ? null : count(view.totalDays);
  // Redundant native-boundary checks exactly mirror current Rust limits.rs;
  // these are NOT new customer quotas or permission to bypass native validation.
  if (bytes.exact > 68_719_476_736n || partitions.exact > 16_384n || processed.exact > 36_600n ||
      (total !== null && (total.exact < processed.exact || total.exact > 36_600n))) return unavailable();
  // serde_json::Value pretty output: ASCII lexicographic keys, exact raw integer
  // tokens, two spaces, no trailing comma, one final LF. Do not JSON.stringify an
  // object containing Number counters or BigInts. All strings are closed native data.
  const fields: readonly (readonly [string, string])[] = [
    ['committed_bytes', bytes.token], ['committed_partitions', partitions.token],
    ['created_at', JSON.stringify(created.millis)], ['expires_at', JSON.stringify(expires.millis)],
    ['job_id', JSON.stringify(id)], ['message', JSON.stringify('Direct export failed.')],
    ['processed_days', processed.token], ['resumable', 'false'],
    ['session_id', JSON.stringify(session)], ['status', JSON.stringify('failed')],
    ...(total === null ? [] : [['total_days', total.token] as const]),
    ['updated_at', JSON.stringify(updated.millis)],
  ];
  return '{\n' + fields.map(([key, token]) => '  ' + JSON.stringify(key) + ': ' + token).join(',\n') + '\n}\n';
}
/** Native owns one read of the already admitted historical v1 job. */
async function readStatus(port: NativeFailedV1JobStatusPort, expectedJobId?: string): Promise<Readonly<{
  stdout: string; stderr: ''; exitCode: 0;
}>> {
  try {
    if (port === null || typeof port !== 'object' || Reflect.ownKeys(port).length !== 1) return unavailable();
    const method = Object.getOwnPropertyDescriptor(port, 'loadFailedV1JobStatus');
    if (!method || !Object.hasOwn(method, 'value') || typeof method.value !== 'function') return unavailable();
    const reply: unknown = await Reflect.apply(method.value, port, []);
    return Object.freeze({ stdout: project(reply, expectedJobId), stderr: '', exitCode: 0 });
  } catch {
    return unavailable();
  }
}

/** Existing private ABI without any command-routing authority. */
export async function readFailedV1JobStatus(port: NativeFailedV1JobStatusPort): Promise<Readonly<{
  stdout: string; stderr: ''; exitCode: 0;
}>> {
  return readStatus(port);
}

export interface NativeBoundFailedV1JobStatus {
  readonly role: 'private_failed_v1_job_status';
  readonly jobId: string;
  readonly loadFailedV1JobStatus: NativeFailedV1JobStatusPort['loadFailedV1JobStatus'];
}

/** A host binds the public job selector and supplies only one zero-argument native read. */
export async function readBoundFailedV1JobStatus(value: unknown, requestedId: string): Promise<Readonly<{
  stdout: string; stderr: ''; exitCode: 0;
}>> {
  const id = uuid(requestedId);
  if (value === null || typeof value !== 'object' || !Object.isFrozen(value)) return unavailable();
  const fields = Object.getOwnPropertyDescriptors(value);
  const read: unknown = fields.loadFailedV1JobStatus?.value;
  if (Reflect.ownKeys(fields).length !== 3 || fields.role?.value !== 'private_failed_v1_job_status' ||
      fields.jobId?.value !== id || typeof read !== 'function') return unavailable();
  return readStatus({ loadFailedV1JobStatus: () => Reflect.apply(read, value, []) }, id);
}
