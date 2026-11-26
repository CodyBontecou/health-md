type ExportBinding =
  | { readonly phase: 'resume'; readonly source: string; readonly requested: string | null }
  | {
    readonly phase: 'request';
    readonly source: string;
    readonly selected: string;
    readonly generated: boolean;
    readonly wireDestination: boolean;
    readonly localDestination: 'absent' | 'utf8' | 'invalid_encoding';
  }
  | {
    readonly phase: 'retained';
    readonly selected: string;
    readonly local: string;
    readonly saved: { readonly source_installation_id: string; readonly destination_installation_id: string } | null;
  };

type BindingAction =
  | { readonly action: 'admit' | 'destination_shape' | 'destination_encoding' }
  | { readonly action: 'unpaired'; readonly device: string };

/** Classify the binding using native trust and path observations. */
export function planDirectV2ExportBinding(input: ExportBinding): BindingAction {
  switch (input.phase) {
    case 'resume':
      return input.requested === null || input.requested === input.source
        ? { action: 'admit' }
        : { action: 'unpaired', device: input.requested };
    case 'request':
      if (input.source !== input.selected) return { action: 'unpaired', device: input.source };
      if (input.generated !== input.wireDestination || input.generated !== (input.localDestination !== 'absent')) {
        return { action: 'destination_shape' };
      }
      if (input.localDestination === 'invalid_encoding') return { action: 'destination_encoding' };
      return { action: 'admit' };
    case 'retained':
      return input.saved === null ||
        (input.saved.source_installation_id === input.selected && input.saved.destination_installation_id === input.local)
        ? { action: 'admit' }
        : { action: 'unpaired', device: input.selected };
  }
}
