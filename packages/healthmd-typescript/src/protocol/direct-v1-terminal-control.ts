type TerminalMessage =
  | { readonly kind: 'binary' | 'ping' | 'other' }
  | { readonly kind: 'finalize' | 'completion_confirmed' | 'cancel_acknowledged'; readonly jobID: string };

interface TerminalInput {
  readonly jobID: string;
  /** Null is the standalone cancellation waiter after native heartbeat handling. */
  readonly finalized: boolean | null;
  readonly message: TerminalMessage;
}

type TerminalAction = 'dispatch' | 'ignore' | 'complete' | 'cancel' | 'unexpected_message';

/** Classify controls from the authenticated channel before touching durable state. */
export function planDirectV1TerminalControl({ jobID, finalized, message }: TerminalInput): TerminalAction {
  const boundCancel = message.kind === 'cancel_acknowledged' && message.jobID === jobID;
  if (finalized === null) return boundCancel ? 'cancel' : 'unexpected_message';
  if (finalized) {
    if (message.kind === 'completion_confirmed' && message.jobID === jobID) return 'complete';
    if (message.kind === 'ping' || (message.kind === 'finalize' && message.jobID === jobID)) return 'dispatch';
    return 'unexpected_message';
  }
  if (boundCancel) return 'cancel';
  if (message.kind === 'completion_confirmed' || message.kind === 'cancel_acknowledged') return 'ignore';
  return 'dispatch';
}
