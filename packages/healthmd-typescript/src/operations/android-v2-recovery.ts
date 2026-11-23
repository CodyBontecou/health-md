export type AndroidV2RecoveryAction = 'cached' | 'connect' | 'reconcile' | 'blocked';

/** Plan recovery from a native-validated durable state. The host retains the journal and lease. */
export function planAndroidV2Recovery(state: unknown): AndroidV2RecoveryAction {
  switch (state) {
    case 'completed':
      return 'cached';
    case 'awaiting_peer_acknowledgement':
      return 'reconcile';
    case 'cancelled':
    case 'cancellation_pending':
    case 'failed':
      return 'blocked';
    case 'queued':
    case 'connecting':
    case 'sent':
    case 'accepted':
    case 'preparing':
    case 'transferring':
    case 'paused':
      return 'connect';
    default:
      throw new Error('Unknown native Android v2 job state.');
  }
}
