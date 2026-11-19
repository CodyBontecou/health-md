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

const jobId = '01234567-89ab-4cde-8012-3456789ac002';
const unavailable = (): never => { throw new PrivateBoundV1JobCancelScope(); };

export async function cancelBoundV1Job(port: NativeBoundV1JobCancelPort): Promise<DirectCancelResult> {
  try {
    const [version, retainedId, outcome] = await readBoundCancelOutcome(port, 'cancelBoundV1Job');
    if (version !== 1 || retainedId !== jobId) return unavailable();
    if (outcome === 'cancelled') return renderDirectCancel({ job_id: retainedId, status: outcome }, 0);
    if (outcome !== 'cancellation_pending') return unavailable();
    return renderDirectCancellationPending();
  } catch {
    return unavailable();
  }
}
