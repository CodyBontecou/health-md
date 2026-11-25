export interface AutomationComposerDraft<MetricKey extends string | number = string> {
  readonly fields: ReadonlyMap<MetricKey, boolean>;
  readonly note?: boolean;
}

export interface SavedAutomationComposerChoices<MetricKey extends string | number> {
  readonly fields: ReadonlyMap<MetricKey, Readonly<{ enabled: boolean; canEnable: boolean }>>;
  readonly note: Readonly<{ enabled: boolean; only?: boolean }>;
}

/** Apply staged overrides to current native choices without opening or saving a profile. */
export function applyAutomationComposerDraft<MetricKey extends string | number>(
  draft: AutomationComposerDraft<MetricKey>,
  saved: SavedAutomationComposerChoices<MetricKey>,
) {
  const fields = new Map<MetricKey, boolean>();
  for (const [key, { enabled, canEnable }] of saved.fields) {
    const staged = draft.fields.get(key);
    fields.set(key, staged !== undefined && (!staged || canEnable) ? staged : enabled);
  }
  const note = {
    enabled: draft.note ?? saved.note.enabled,
    ...(saved.note.only === undefined ? {} : { only: draft.note === false ? false : saved.note.only }),
  };
  return { fields, note };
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
