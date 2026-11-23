export interface AutomationComposerDraft<MetricKey extends string | number = string> {
  readonly fields: ReadonlyMap<MetricKey, boolean>;
  readonly note?: boolean;
}

export function isAutomationComposerDraftEmpty(draft: AutomationComposerDraft<string | number>): boolean {
  return draft.fields.size === 0 && draft.note === undefined;
}

/** Native supplies the current saved selection for this metric. */
export function toggleAutomationComposerField<MetricKey extends string | number>(
  draft: AutomationComposerDraft<MetricKey>,
  metricId: MetricKey,
  saved: boolean,
): AutomationComposerDraft<MetricKey> {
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
export function toggleAutomationComposerNote<MetricKey extends string | number>(
  draft: AutomationComposerDraft<MetricKey>,
  saved: boolean,
): AutomationComposerDraft<MetricKey> {
  const next = !(draft.note ?? saved);
  return next === saved ? { fields: draft.fields } : { fields: draft.fields, note: next };
}
