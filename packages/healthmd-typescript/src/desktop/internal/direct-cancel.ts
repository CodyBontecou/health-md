import { writeDesktopJson } from '../json.js';

export type DirectCancelResult = Readonly<{ stdout: string; stderr: ''; exitCode: 0 | 1 }>;
type NativeCancellationOutcome = 'acknowledged' | 'terminal_replay' | 'cancellation_pending';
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

function renderDirectCancel(value: unknown, exitCode: 0 | 1): DirectCancelResult {
  let stdout = '';
  writeDesktopJson(value, {
    stdout: { write(text) { stdout += text; } },
    stderr: { write() { throw new TypeError(); } },
  });
  return Object.freeze({ stdout, stderr: '', exitCode });
}

function renderDirectCancellationPending(): DirectCancelResult {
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

/** Project a cancellation outcome already decided by native Direct. */
export function projectDirectCancellation(
  protocol: 1 | 2, jobId: string, outcome: NativeCancellationOutcome,
): DirectCancelResult {
  if (outcome === 'cancellation_pending') return renderDirectCancellationPending();
  const result = { job_id: jobId, status: 'cancelled' };
  return renderDirectCancel(protocol === 1 ? result : {
    ...result, cancellation_applied: outcome === 'acknowledged',
  }, 0);
}

/** Read one bounded native comparison frame without giving the preview any job authority. */
export function replayDirectCancellation(frame: unknown): DirectCancelResult {
  const [version, role, protocol, jobId, outcome] = ownData(frame, ['version', 'role', 'protocol', 'jobId', 'outcome']);
  if (version !== 1 || role !== 'direct_cancellation_compare' || (protocol !== 1 && protocol !== 2) ||
      typeof jobId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(jobId) ||
      (outcome !== 'acknowledged' && outcome !== 'terminal_replay' && outcome !== 'cancellation_pending')) {
    throw new TypeError('Invalid native cancellation view.');
  }
  return projectDirectCancellation(protocol, jobId, outcome);
}
