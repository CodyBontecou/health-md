type DurableRead =
  | { readonly kind: 'missing' | 'read_failed' }
  | {
    readonly kind: 'retained';
    readonly completed: boolean;
    readonly savedRequest: string;
    readonly requestedRequest: string;
    readonly savedDestination: string | null;
    readonly requestedDestination: string | null;
  };

interface DurableExportOpenInput {
  readonly phase: 'probe' | 'locked';
  readonly canCreate: boolean;
  readonly read: DurableRead;
}

type DurableExportOpenAction = 'create' | 'missing' | 'read_failed' | 'changed' | 'cached' | 'lease' | 'execute';

/** Classify a read of the native durable request and local destination using exact canonical text. */
export function planDirectDurableExportOpen({ phase, canCreate, read }: DurableExportOpenInput): DurableExportOpenAction {
  if (read.kind === 'missing') return phase === 'probe' && canCreate ? 'create' : 'missing';
  if (read.kind !== 'retained') return 'read_failed';
  if (read.savedRequest !== read.requestedRequest || read.savedDestination !== read.requestedDestination) return 'changed';
  if (read.completed) return 'cached';
  return phase === 'probe' ? 'lease' : 'execute';
}
