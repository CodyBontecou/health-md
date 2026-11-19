/** Private CLI projection for one retained Android v2 job. */
import {
  readBoundCancelOutcome,
  renderDirectCancel,
  renderDirectCancellationPending,
  type DirectCancelResult,
} from './internal/direct-cancel.js';

export interface NativeBoundAndroidV2JobCancelPort {
  cancelBoundAndroidV2Job(): Promise<unknown>;
}

export class PrivateBoundAndroidV2JobCancelScope extends Error {
  constructor() {
    super('Private Android job cancellation unavailable.');
    this.name = 'PrivateBoundAndroidV2JobCancelScope';
  }
}

const jobId = '01234567-89ab-4cde-8012-3456789abcee';
const unavailable = (): never => { throw new PrivateBoundAndroidV2JobCancelScope(); };

export async function cancelBoundAndroidV2Job(port: NativeBoundAndroidV2JobCancelPort): Promise<DirectCancelResult> {
  try {
    const [version, retainedId, outcome] = await readBoundCancelOutcome(port, 'cancelBoundAndroidV2Job');
    if (version !== 2 || retainedId !== jobId) return unavailable();
    if (outcome === 'cancellation_pending') return renderDirectCancellationPending();
    if (outcome !== 'acknowledged' && outcome !== 'terminal_replay') return unavailable();
    return renderDirectCancel({
      cancellation_applied: outcome === 'acknowledged',
      job_id: retainedId,
      status: 'cancelled',
    }, 0);
  } catch {
    return unavailable();
  }
}
