import { losslessJson } from '../../encoding/json.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from '../json.js';
import { nativeReply, ownData, readBoundCommandResult } from './direct-job-native.js';
import { jobCommandError } from './direct-job-failure.js';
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

function renderDirectCancel(value: unknown, exitCode: 0 | 1): DirectCancelResult {
  let stdout = '';
  writeDesktopJson(value, {
    stdout: { write(text) { stdout += text; } },
    stderr: { write() { throw new TypeError(); } },
  });
  return Object.freeze({ stdout, stderr: '', exitCode });
}

function cancelledDocument(protocol: 1 | 2, jobId: string, applied: boolean) {
  const document = { job_id: jobId, status: 'cancelled' };
  return protocol === 1 ? document : { ...document, cancellation_applied: applied };
}

/** Project a cancellation outcome already decided by native Direct. */
export function projectDirectCancellation(
  protocol: 1 | 2, jobId: string, outcome: NativeCancellationOutcome,
): DirectCancelResult {
  if (outcome === 'cancellation_pending') return renderDirectCancel(jobCommandError('cancel', 'direct_cancellation_pending')!, 1);
  return renderDirectCancel(cancelledDocument(protocol, jobId, outcome === 'acknowledged'), 0);
}

export async function runBoundDirectCancellation(
  capabilities: object, argv: readonly string[], jobId: string, output: DesktopOutput, human: boolean,
): Promise<0 | 1 | undefined> {
  try {
    const read = await readBoundCommandResult(capabilities, 'directCancellation',
      'healthmd.native_direct_cancellation', 'readBoundCancellation', { argv, jobId });
    if (!read) return;
    const [settledJob, outcome, protocol, error] = ownData(read.view, ['jobId', 'outcome', 'protocol', 'error']);
    if (settledJob !== jobId) throw new TypeError();
    if (outcome === 'failure') {
      const document = protocol === null ? jobCommandError('cancel', error) : undefined;
      if (!document) throw new TypeError();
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
