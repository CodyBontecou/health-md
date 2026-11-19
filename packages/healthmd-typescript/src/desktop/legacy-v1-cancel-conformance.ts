/** Private CLI projection for one retained bound legacy job. */
import { writeDesktopJson } from './json.js';

export interface NativeBoundV1JobCancelPort {
  cancelBoundV1Job(): Promise<unknown>;
}

export class PrivateBoundV1JobCancelScope extends Error {
  constructor() {
    super('Private legacy job cancellation unavailable.');
    this.name = 'PrivateBoundV1JobCancelScope';
  }
}

type CancelResult = Readonly<{ stdout: string; stderr: ''; exitCode: 0 | 1 }>;

const jobId = '01234567-89ab-4cde-8012-3456789ac002';
const unavailable = (): never => { throw new PrivateBoundV1JobCancelScope(); };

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

function render(value: unknown, exitCode: 0 | 1): CancelResult {
  let stdout = '';
  writeDesktopJson(value, {
    stdout: { write(text) { stdout += text; } },
    stderr: { write() { return unavailable(); } },
  });
  return Object.freeze({ stdout, stderr: '', exitCode });
}

export async function cancelBoundV1Job(port: NativeBoundV1JobCancelPort): Promise<CancelResult> {
  try {
    const [cancel] = ownData(port, ['cancelBoundV1Job']);
    if (typeof cancel !== 'function') return unavailable();
    const reply: unknown = Reflect.apply(cancel, port, []);
    // Only the same-realm native Promise is admitted. Never assimilate a caller's thenable.
    if (reply === null || typeof reply !== 'object' ||
        Object.getPrototypeOf(reply) !== Promise.prototype ||
        Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) {
      return unavailable();
    }
    const view: unknown = await Promise.prototype.then.call(reply);
    const [version, retainedId, outcome] = ownData(view, ['version', 'jobId', 'outcome']);
    if (version !== 1 || retainedId !== jobId) return unavailable();
    if (outcome === 'cancelled') return render({ job_id: retainedId, status: outcome }, 0);
    if (outcome !== 'cancellation_pending') return unavailable();
    return render({
      command: 'healthmd cancel',
      error: 'direct_cancellation_pending',
      help_command: 'healthmd cancel --help',
      message: 'Cancellation is pending delivery to the authenticated mobile source.',
      next_actions: [{
        command_template: 'healthmd status --job <JOB_UUID>',
        description: 'Keep the source app foreground and inspect acknowledgement state.',
      }],
      schema: 'healthmd.cli_error',
      schema_version: 1,
      status: 'failure',
    }, 1);
  } catch {
    return unavailable();
  }
}
