import { losslessJson } from '../../encoding/json.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from '../json.js';
import { renderDocumentPresentation } from './document-presentation.js';
import { writeCliError } from './structured-presentation.js';

export type DirectCancelResult = Readonly<{ stdout: string; stderr: ''; exitCode: 0 | 1 }>;
type NativeCancellationOutcome = 'acknowledged' | 'terminal_replay' | 'cancellation_pending';
type BoundCancelMethod = 'cancelBoundV1Job' | 'cancelBoundAndroidV2Job' | 'replayTerminalV1Cancellation';
type BoundCancelScope = Readonly<{ role: string; jobId: string }>;

export interface NativeDirectCancellation {
  readonly schema: 'healthmd.native_direct_cancellation';
  readonly schemaVersion: 1;
  readonly argv: readonly string[];
  readonly jobId: string;
  /** Read the disposition of the exact cancellation already owned by the native host. */
  readBoundCancellation(): Promise<unknown>;
}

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
  const view = await nativeReply(cancel, port);
  return ownData(view, ['version', 'jobId', 'outcome']);
}

async function nativeReply(read: unknown, owner: unknown): Promise<unknown> {
  if (typeof read !== 'function') throw new TypeError();
  const reply = Reflect.apply(read, owner, []);
  // Only an unmodified same-realm Promise can carry the native view.
  if (reply === null || typeof reply !== 'object' ||
      Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) {
    throw new TypeError();
  }
  return Promise.prototype.then.call(reply);
}

function renderDirectCancel(value: unknown, exitCode: 0 | 1): DirectCancelResult {
  let stdout = '';
  writeDesktopJson(value, {
    stdout: { write(text) { stdout += text; } },
    stderr: { write() { throw new TypeError(); } },
  });
  return Object.freeze({ stdout, stderr: '', exitCode });
}

const help = { command: 'healthmd cancel --help', description: 'Review accepted arguments and examples.' };
const verifyJob = {
  command_template: 'healthmd status --job <JOB_UUID>',
  description: 'Verify the exact durable job ID and current state.',
};
const errors = {
  direct_cancellation_pending: {
    message: 'Cancellation is pending delivery to the authenticated mobile source.',
    next_actions: [{
      command_template: 'healthmd status --job <JOB_UUID>',
      description: 'Keep the source app foreground and inspect acknowledgement state.',
    }],
  },
  direct_job_busy: {
    message: 'Another process is using this durable direct job.',
    next_actions: [
      { action: 'Wait for the other Health.md CLI process using this durable job to finish.' },
      { command_template: 'healthmd status --job <JOB_UUID>',
        description: 'Inspect durable state after the other process releases the job.' },
    ],
  },
  job_not_found: {
    message: 'The durable direct job was not found.',
    next_actions: [verifyJob, help],
  },
  job_expired: {
    message: 'The durable direct job expired after seven days.',
    next_actions: [verifyJob, help],
  },
  direct_job_not_resumable: {
    message: 'The durable direct job cannot resume from its current state.',
    next_actions: [verifyJob, help],
  },
  direct_device_not_paired: {
    message: 'The selected mobile source is not paired.',
    next_actions: [
      { command: 'healthmd direct devices',
        description: 'Check which mobile sources are trusted locally and copy an exact installation UUID.' },
      { command: 'healthmd direct pair', description: 'Pair an open mobile app when no usable trust exists.' },
    ],
  },
} as const;

function failureDocument(code: keyof typeof errors) {
  return {
    command: 'healthmd cancel',
    error: code,
    help_command: help.command,
    ...errors[code],
    schema: 'healthmd.cli_error',
    schema_version: 1,
    status: 'failure',
  };
}

function cancelledDocument(protocol: 1 | 2, jobId: string, applied: boolean) {
  const document = { job_id: jobId, status: 'cancelled' };
  return protocol === 1 ? document : { ...document, cancellation_applied: applied };
}

/** Project a cancellation outcome already decided by native Direct. */
export function projectDirectCancellation(
  protocol: 1 | 2, jobId: string, outcome: NativeCancellationOutcome,
): DirectCancelResult {
  if (outcome === 'cancellation_pending') return renderDirectCancel(failureDocument('direct_cancellation_pending'), 1);
  return renderDirectCancel(cancelledDocument(protocol, jobId, outcome === 'acknowledged'), 0);
}

export async function runBoundDirectCancellation(
  capabilities: object, argv: readonly string[], jobId: string, output: DesktopOutput, human: boolean,
): Promise<0 | 1 | undefined> {
  try {
    const binding = Object.getOwnPropertyDescriptor(capabilities, 'directCancellation');
    if (!binding) return;
    if (!Object.hasOwn(binding, 'value')) throw new TypeError();
    const owner: unknown = binding.value;
    if (owner === undefined) return;
    const [schema, version, nativeArgv, nativeJob, read] =
      ownData(owner, ['schema', 'schemaVersion', 'argv', 'jobId', 'readBoundCancellation']);
    if (!Object.isFrozen(owner) || schema !== 'healthmd.native_direct_cancellation' || version !== 1 ||
        nativeJob !== jobId || typeof read !== 'function' || !Array.isArray(nativeArgv) ||
        !Object.isFrozen(nativeArgv) || nativeArgv.length !== argv.length ||
        argv.some((word, index) => Object.getOwnPropertyDescriptor(nativeArgv, index)?.value !== word)) {
      throw new TypeError();
    }
    const [settledJob, outcome, protocol, error] = ownData(
      await nativeReply(read, owner), ['jobId', 'outcome', 'protocol', 'error'],
    );
    if (settledJob !== jobId) throw new TypeError();
    if (outcome === 'failure') {
      if (protocol !== null || typeof error !== 'string' || !Object.hasOwn(errors, error)) throw new TypeError();
      const document = failureDocument(error as keyof typeof errors);
      if (human) writeCliError(document, output);
      else writeDesktopJson(document, output);
      return 1;
    }
    if ((outcome !== 'acknowledged' && outcome !== 'terminal_replay') ||
        (protocol !== 1 && protocol !== 2) || error !== null) throw new TypeError();
    const document = cancelledDocument(protocol, jobId, outcome === 'acknowledged');
    if (human) {
      const bytes = encodeUtf8(serializeDesktopJson(document))!;
      const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
      if (!parsed.ok) throw new TypeError();
      output.stdout.write(renderDocumentPresentation(parsed.value, output.presentation));
    } else writeDesktopJson(document, output);
    return 0;
  } catch {
    output.stderr.write('healthmd: private native cancellation unavailable\n');
    return 1;
  }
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
