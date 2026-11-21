/** Private coexistence projections from actual retained native job outcomes. */
import { writeDesktopJson } from './json.js';

export interface NativeFailedV1JobResumePort {
  /** One fixed native resume_raw invocation. */
  refuseFailedV1JobResume(): Promise<unknown>;
}
export const failedV1ResumeJobId = '22222222-2222-4222-8222-222222222222';
export interface NativeBoundFailedV1JobResume {
  readonly role: 'private_failed_v1_job_resume';
  readonly jobId: typeof failedV1ResumeJobId;
  readonly refuseFailedV1JobResume: NativeFailedV1JobResumePort['refuseFailedV1JobResume'];
}
export interface NativeExpiredV1JobResumePort {
  /** Native v2 absence followed by expired v1 admission. */
  refuseExpiredV1JobResume(): Promise<unknown>;
}
export interface NativeMissingV1JobStatusPort {
  /** Native v1 absence followed by v2 absence. */
  loadMissingV1JobStatus(): Promise<unknown>;
}
export class PrivateFailedV1JobResumeScope extends Error {
  constructor() {
    super('Private failed job resume unavailable.');
    this.name = 'PrivateFailedV1JobResumeScope';
  }
}
type Failure = Readonly<{ stdout: string; stderr: ''; exitCode: 1 }>;
const unavailable = (): never => { throw new PrivateFailedV1JobResumeScope(); };

function readOwn(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  if (Reflect.ownKeys(value).length !== keys.length) return unavailable();
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) return unavailable();
    copy[key] = field.value;
  }
  return copy;
}

async function nativeOutcome(port: unknown, methodName: string, keys: readonly string[]) {
  const method = readOwn(port, [methodName])[methodName];
  if (typeof method !== 'function') return unavailable();
  return readOwn(await Reflect.apply(method, port, []), keys);
}

function writeFailure(command: 'resume' | 'status', error: string, message: string): Failure {
  let stdout = '';
  writeDesktopJson({
    command: 'healthmd ' + command, error, help_command: 'healthmd ' + command + ' --help',
    message,
    next_actions: [
      { command_template: 'healthmd status --job <JOB_UUID>', description: 'Verify the exact durable job ID and current state.' },
      { command: 'healthmd ' + command + ' --help', description: 'Review accepted arguments and examples.' },
    ],
    schema: 'healthmd.cli_error', schema_version: 1, status: 'failure',
  }, { stdout: { write(value) { stdout += value; } }, stderr: { write() { return unavailable(); } } });
  return Object.freeze({ stdout, stderr: '', exitCode: 1 });
}

async function readFailedResume(port: NativeFailedV1JobResumePort, requestedId?: string): Promise<Failure> {
  try {
    const view = await nativeOutcome(port, 'refuseFailedV1JobResume', ['version', 'outcome', 'jobId', 'state']);
    if (view.version !== 1 || view.outcome !== 'job_not_resumable' || view.state !== 'failed' ||
        typeof view.jobId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(view.jobId) ||
        view.jobId === '00000000-0000-0000-0000-000000000000' ||
        (requestedId !== undefined && view.jobId !== requestedId)) return unavailable();
    return writeFailure('resume', 'direct_job_not_resumable', 'The durable direct job cannot resume from its current state.');
  } catch {
    return unavailable();
  }
}

export function refuseFailedV1JobResume(port: NativeFailedV1JobResumePort): Promise<Failure> {
  return readFailedResume(port);
}

/** The selected host supplies one native callback after binding the historical v1 job. */
export async function refuseBoundFailedV1JobResume(value: unknown, requestedId: string): Promise<Failure> {
  if (requestedId !== failedV1ResumeJobId || value === null || typeof value !== 'object' ||
      Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null ||
      !Object.isFrozen(value)) return unavailable();
  const fields = readOwn(value, ['role', 'jobId', 'refuseFailedV1JobResume']);
  const refuse = fields.refuseFailedV1JobResume;
  if (fields.role !== 'private_failed_v1_job_resume' || fields.jobId !== requestedId ||
      typeof refuse !== 'function') return unavailable();
  return readFailedResume({ refuseFailedV1JobResume: () => Reflect.apply(refuse, value, []) }, requestedId);
}

async function expiryFailure(
  port: NativeExpiredV1JobResumePort | NativeMissingV1JobStatusPort,
  command: 'resume' | 'status',
  method: 'refuseExpiredV1JobResume' | 'loadMissingV1JobStatus',
  error: 'job_expired' | 'job_not_found',
  message: string,
): Promise<Failure> {
  try {
    const view = await nativeOutcome(port, method, ['version', 'outcome', 'jobId']);
    if (view.version !== 1 || view.outcome !== error ||
        view.jobId !== '22222222-2222-4222-8222-222222222222') return unavailable();
    return writeFailure(command, error, message);
  } catch {
    return unavailable();
  }
}

export function refuseExpiredV1JobResume(port: NativeExpiredV1JobResumePort): Promise<Failure> {
  return expiryFailure(port, 'resume', 'refuseExpiredV1JobResume', 'job_expired',
    'The durable direct job expired after seven days.');
}

export function reportMissingV1JobAfterExpiry(port: NativeMissingV1JobStatusPort): Promise<Failure> {
  return expiryFailure(port, 'status', 'loadMissingV1JobStatus', 'job_not_found',
    'The durable direct job was not found.');
}
