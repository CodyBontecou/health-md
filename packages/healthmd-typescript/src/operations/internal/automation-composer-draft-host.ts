import {
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from './automation-composer-draft.js';
import type { AutomationComposerDraft } from './automation-composer-draft.js';

const maximumRequestLength = 32 * 1024;
const maximumStagedFields = 512;

function reject(): never {
  throw Error('automation_composer_draft_request_rejected');
}

function isMetricKey(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Closed comparison of one toggle on projected native choices. No settings are accepted. */
export function compareAutomationComposerDraft(request: unknown): string {
  if (typeof request !== 'string' || request.length > maximumRequestLength) reject();
  let decoded: unknown;
  try {
    decoded = JSON.parse(request);
  } catch {
    reject();
  }
  if (!Array.isArray(decoded) || decoded.length !== 4) reject();
  const [stagedFields, stagedNote, metricKey, saved] = decoded;
  if (!Array.isArray(stagedFields) || stagedFields.length > maximumStagedFields
    || (stagedNote !== null && typeof stagedNote !== 'boolean')
    || (metricKey !== null && !isMetricKey(metricKey)) || typeof saved !== 'boolean') reject();

  const fields = new Map<number, boolean>();
  for (const pair of stagedFields) {
    if (!Array.isArray(pair) || pair.length !== 2) reject();
    const [key, value] = pair;
    if (!isMetricKey(key) || typeof value !== 'boolean' || fields.has(key)) reject();
    fields.set(key, value);
  }

  const draft: AutomationComposerDraft<number> = stagedNote === null ? { fields } : { fields, note: stagedNote };
  const next = metricKey === null
    ? toggleAutomationComposerNote(draft, saved)
    : toggleAutomationComposerField(draft, metricKey, saved);
  if (next.fields.size > maximumStagedFields) reject();
  const orderedFields = [...next.fields].sort(([left], [right]) => left - right);
  return JSON.stringify([orderedFields, next.note ?? null, isAutomationComposerDraftEmpty(next)]);
}
