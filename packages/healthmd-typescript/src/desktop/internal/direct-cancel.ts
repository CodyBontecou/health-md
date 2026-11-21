import { writeDesktopJson } from '../json.js';

export type DirectCancelResult = Readonly<{ stdout: string; stderr: ''; exitCode: 0 | 1 }>;
type BoundCancelMethod = 'cancelBoundV1Job' | 'cancelBoundAndroidV2Job' | 'replayTerminalV1Cancellation';
type BoundCancelScope = Readonly<{ role: string; jobId: string }>;

function ownData(value: unknown, keys: readonly string[]): readonly unknown[] {
  if (value === null || typeof value !== 'object') throw new TypeError();
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Reflect.ownKeys(value).length !== keys.length) throw new TypeError();
  return keys.map(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) throw new TypeError();
    return field.value;
  });
}

export async function readBoundCancelOutcome(
  port: unknown,
  method: BoundCancelMethod,
  scope?: BoundCancelScope,
): Promise<readonly unknown[]> {
  const fields = scope === undefined ? [method] : [method, 'role', 'jobId'];
  const [cancel, role, jobId] = ownData(port, fields);
  if (typeof cancel !== 'function' ||
      (scope !== undefined && (!Object.isFrozen(port) || role !== scope.role || jobId !== scope.jobId))) {
    throw new TypeError();
  }
  const reply: unknown = Reflect.apply(cancel, port, []);
  // Only an unmodified same-realm Promise can carry the native view.
  if (reply === null || typeof reply !== 'object' ||
      Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) {
    throw new TypeError();
  }
  const view: unknown = await Promise.prototype.then.call(reply);
  return ownData(view, ['version', 'jobId', 'outcome']);
}

export function renderDirectCancel(value: unknown, exitCode: 0 | 1): DirectCancelResult {
  let stdout = '';
  writeDesktopJson(value, {
    stdout: { write(text) { stdout += text; } },
    stderr: { write() { throw new TypeError(); } },
  });
  return Object.freeze({ stdout, stderr: '', exitCode });
}

export function renderDirectCancellationPending(): DirectCancelResult {
  return renderDirectCancel({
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
}
