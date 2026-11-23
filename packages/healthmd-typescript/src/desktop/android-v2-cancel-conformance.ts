/** Private CLI projection for one retained Android v2 job. */
import {
  readBoundCancelOutcome,
  projectDirectCancellation,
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
    if (outcome !== 'acknowledged' && outcome !== 'terminal_replay' && outcome !== 'cancellation_pending') return unavailable();
    return projectDirectCancellation(2, retainedId, outcome);
  } catch {
    return unavailable();
  }
}
