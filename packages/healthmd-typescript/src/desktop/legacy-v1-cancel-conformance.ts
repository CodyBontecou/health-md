/** Private CLI projection for one retained bound legacy job. */
import {
  readBoundCancelOutcome,
  renderDirectCancel,
  renderDirectCancellationPending,
  type DirectCancelResult,
} from './internal/direct-cancel.js';

export interface NativeBoundV1JobCancelPort {
  cancelBoundV1Job(): Promise<unknown>;
}

export class PrivateBoundV1JobCancelScope extends Error {
  constructor() {
    super('Private legacy job cancellation unavailable.');
    this.name = 'PrivateBoundV1JobCancelScope';
  }
}

export const terminalV1CancelJobId = '01234567-89ab-4cde-8012-3456789ac002';
const replayScope = Object.freeze({
  role: 'private_v1_cancel_terminal_replay',
  jobId: terminalV1CancelJobId,
} as const);

export interface NativeTerminalV1CancelReplay {
  readonly role: typeof replayScope.role;
  readonly jobId: typeof terminalV1CancelJobId;
  replayTerminalV1Cancellation(): Promise<unknown>;
}
const unavailable = (): never => { throw new PrivateBoundV1JobCancelScope(); };

export async function cancelBoundV1Job(port: NativeBoundV1JobCancelPort): Promise<DirectCancelResult> {
  try {
    const [version, retainedId, outcome] = await readBoundCancelOutcome(port, 'cancelBoundV1Job');
    if (version !== 1 || retainedId !== terminalV1CancelJobId) return unavailable();
    if (outcome === 'cancelled') return renderDirectCancel({ job_id: retainedId, status: outcome }, 0);
    if (outcome !== 'cancellation_pending') return unavailable();
    return renderDirectCancellationPending();
  } catch {
    return unavailable();
  }
}

/** Admit one native-confirmed no-op, independently of an acknowledged cancellation. */
export async function replayBoundTerminalV1Cancellation(value: unknown): Promise<DirectCancelResult> {
  try {
    const [version, retainedId, outcome] = await readBoundCancelOutcome(value, 'replayTerminalV1Cancellation', replayScope);
    if (version !== 1 || retainedId !== terminalV1CancelJobId || outcome !== 'terminal_replay') return unavailable();
    return renderDirectCancel({ job_id: retainedId, status: 'cancelled' }, 0);
  } catch {
    return unavailable();
  }
}
