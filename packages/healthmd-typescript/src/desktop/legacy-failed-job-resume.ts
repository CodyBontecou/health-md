/** Private coexistence scope: render only an ACTUAL incumbent failed-job refusal. */
import { writeDesktopJson } from './json.js';
export interface NativeFailedV1JobResumePort {
  /** One fixed native resume_raw invocation; no job/root/transport selectors. */
  refuseFailedV1JobResume(): Promise<unknown>;
}
export class PrivateFailedV1JobResumeScope extends Error {
  constructor() {
    super('Private failed job resume unavailable.');
    this.name = 'PrivateFailedV1JobResumeScope';
  }
}
const unavailable = (): never => { throw new PrivateFailedV1JobResumeScope(); };
function refusal(value: unknown): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  const keys = ['version', 'outcome', 'jobId', 'state'];
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) return unavailable();
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) return unavailable();
    copy[key] = field.value;
  }
  if (copy.version !== 1 || copy.outcome !== 'job_not_resumable' || copy.state !== 'failed' ||
      typeof copy.jobId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(copy.jobId) ||
      copy.jobId === '00000000-0000-0000-0000-000000000000') return unavailable();
}
export async function refuseFailedV1JobResume(port: NativeFailedV1JobResumePort): Promise<Readonly<{
  stdout: string; stderr: ''; exitCode: 1;
}>> {
  try {
    if (port === null || typeof port !== 'object' || Reflect.ownKeys(port).length !== 1) return unavailable();
    const method = Object.getOwnPropertyDescriptor(port, 'refuseFailedV1JobResume');
    if (!method || !Object.hasOwn(method, 'value') || typeof method.value !== 'function') return unavailable();
    refusal(await Reflect.apply(method.value, port, []));
    let stdout = '';
    writeDesktopJson({
      command: 'healthmd resume', error: 'direct_job_not_resumable', help_command: 'healthmd resume --help',
      message: 'The durable direct job cannot resume from its current state.',
      next_actions: [
        { command_template: 'healthmd status --job <JOB_UUID>', description: 'Verify the exact durable job ID and current state.' },
        { command: 'healthmd resume --help', description: 'Review accepted arguments and examples.' },
      ],
      schema: 'healthmd.cli_error', schema_version: 1, status: 'failure',
    }, { stdout: { write(value) { stdout += value; } }, stderr: { write() { return unavailable(); } } });
    return Object.freeze({ stdout, stderr: '', exitCode: 1 });
  } catch {
    return unavailable();
  }
}
