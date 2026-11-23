export interface AutomationComposerDraft {
  readonly fields: ReadonlyMap<string, boolean>;
  readonly note?: boolean;
}

export function isAutomationComposerDraftEmpty(draft: AutomationComposerDraft): boolean {
  return draft.fields.size === 0 && draft.note === undefined;
}

/** Native supplies the current saved selection for this metric. */
export function toggleAutomationComposerField(
  draft: AutomationComposerDraft,
  metricId: string,
  saved: boolean,
): AutomationComposerDraft {
  const next = !(draft.fields.get(metricId) ?? saved);
  const fields = new Map(draft.fields);
  if (next === saved) {
    fields.delete(metricId);
  } else {
    fields.set(metricId, next);
  }
  return { ...draft, fields };
}

/** Native supplies the current saved daily-note switch and applies any requested edit. */
export function toggleAutomationComposerNote(
  draft: AutomationComposerDraft,
  saved: boolean,
): AutomationComposerDraft {
  const next = !(draft.note ?? saved);
  return next === saved ? { fields: draft.fields } : { fields: draft.fields, note: next };
}
