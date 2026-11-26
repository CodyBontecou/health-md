import { planDirectRecovery } from './direct-recovery.js';

interface JobAdmissionInput {
  readonly operation: 'resume' | 'cancel';
  readonly state: string;
  readonly cancellationRequested: boolean;
  readonly pinnedDevice: string | null;
  readonly requestedDevice: string | null;
}

type JobAdmission =
  | { readonly action: 'proceed'; readonly deviceID: string | null }
  | { readonly action: 'already_cancelled' | 'not_resumable' | 'unbound' | 'wrong_device' };

/** Apply the v1 peer policy to native-validated job facts before opening a connection. */
export function planDirectV1JobAdmission(input: JobAdmissionInput): JobAdmission {
  const { operation, state, cancellationRequested, pinnedDevice, requestedDevice } = input;
  const recovery = planDirectRecovery(state);
  if (operation === 'resume') {
    if (cancellationRequested || recovery === 'blocked') return { action: 'not_resumable' };
  } else {
    if (state === 'cancelled') return { action: 'already_cancelled' };
    if (recovery === 'cached' || state === 'failed') return { action: 'not_resumable' };
    if (pinnedDevice === null) return { action: 'unbound' };
  }
  if (requestedDevice !== null && requestedDevice !== pinnedDevice) return { action: 'wrong_device' };
  return { action: 'proceed', deviceID: pinnedDevice };
}
