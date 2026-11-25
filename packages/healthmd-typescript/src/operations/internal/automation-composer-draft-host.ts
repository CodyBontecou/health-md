import {
  applyAutomationComposerDraft,
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from './automation-composer-draft.js';
import type { AutomationComposerDraft } from './automation-composer-draft.js';
import { isAutomationOutputFormat, projectAutomationOutputChoices } from './automation-output-choices.js';
import type { AutomationOutputFormat } from './automation-output-choices.js';
import { projectAutomationRange } from './automation-range-presentation.js';
import type { AutomationRangeSchedule } from './automation-range-presentation.js';

const maximumRequestLength = 32 * 1024;
const maximumStagedFields = 512;

function reject(): never {
  throw Error('automation_composer_draft_request_rejected');
}

function isMetricKey(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean';
}

function projectedDraft(rows: unknown, note: unknown): AutomationComposerDraft<number> {
  if (!Array.isArray(rows) || rows.length > maximumStagedFields || !optionalBoolean(note)) reject();
  const fields = new Map<number, boolean>();
  for (const pair of rows) {
    if (!Array.isArray(pair) || pair.length !== 2) reject();
    const [key, value] = pair;
    if (!isMetricKey(key) || typeof value !== 'boolean' || fields.has(key)) reject();
    fields.set(key, value);
  }
  return note === null ? { fields } : { fields, note };
}

function compareApplication(decoded: readonly unknown[]): string {
  if (decoded.length !== 5) reject();
  const [, stagedFields, stagedNote, savedFields, savedNote] = decoded;
  const draft = projectedDraft(stagedFields, stagedNote);
  if (!Array.isArray(savedFields) || savedFields.length > maximumStagedFields ||
      !Array.isArray(savedNote) || savedNote.length !== 2) reject();
  const [enabled, only] = savedNote;
  if (typeof enabled !== 'boolean' || !optionalBoolean(only)) reject();
  const fields = new Map<number, { enabled: boolean; canEnable: boolean }>();
  for (const row of savedFields) {
    if (!Array.isArray(row) || row.length !== 3) reject();
    const [key, enabled, canEnable] = row;
    if (!isMetricKey(key) || typeof enabled !== 'boolean' || typeof canEnable !== 'boolean' || fields.has(key)) reject();
    fields.set(key, { enabled, canEnable });
  }
  const result = applyAutomationComposerDraft(draft, { fields, note: only === null ? { enabled } : { enabled, only } });
  return JSON.stringify([[...result.fields].sort(([a], [b]) => a - b), [result.note.enabled, result.note.only ?? null]]);
}

function compareOutput(decoded: readonly unknown[]): string {
  if (decoded.length !== 8) reject();
  const [, selectedMetrics, availableMetrics, rows, dailyNoteEnabled, metrics, noteUpdate, noteLeave] = decoded;
  if (!isMetricKey(selectedMetrics) || !isMetricKey(availableMetrics) || typeof dailyNoteEnabled !== 'boolean' ||
      typeof metrics !== 'string' || typeof noteUpdate !== 'string' || typeof noteLeave !== 'string' ||
      !Array.isArray(rows) || rows.length > 4) reject();
  const formats: AutomationOutputFormat[] = [];
  const labels: Partial<Record<AutomationOutputFormat, string>> = {};
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) reject();
    const [format, label] = row;
    if (!isAutomationOutputFormat(format) || typeof label !== 'string' || formats.includes(format)) reject();
    formats.push(format);
    labels[format] = label;
  }
  const result = projectAutomationOutputChoices({ mode: 'formatted', style: 'composer', selectedMetrics,
    availableMetrics, formats, dailyNoteEnabled, labels: { metrics, formats: labels, noteUpdate, noteLeave } });
  if (!result) reject();
  return JSON.stringify([result.metrics ?? null, result.formats ?? null, result.note ?? null]);
}

function compareRange(decoded: readonly unknown[]): string {
  if (decoded.length !== 5) reject();
  const [, platform, lookbackDays, todayRefreshEnabled, platformOption] = decoded;
  if ((platform !== 'apple' && platform !== 'android') ||
      typeof todayRefreshEnabled !== 'boolean' || typeof platformOption !== 'boolean') reject();
  if (lookbackDays === null && (todayRefreshEnabled || platformOption)) reject();
  if (lookbackDays !== null && (typeof lookbackDays !== 'number' || !Number.isSafeInteger(lookbackDays))) reject();
  const schedule: AutomationRangeSchedule | null = lookbackDays === null ? null : platform === 'apple'
    ? { platform, lookbackDays, todayRefreshEnabled, includeToday: platformOption }
    : { platform, lookbackDays, todayRefreshEnabled, isEnabled: platformOption };
  const result = projectAutomationRange(decoded[0] === 'summary-range' ? 'summary' : 'composer', schedule);
  if (!result) reject();
  return JSON.stringify([result.kind, result.dayCount]);
}

/** Compare native editor choices using bounded synthetic inputs and local metric keys. */
export function compareAutomationComposerDraft(request: unknown): string {
  if (typeof request !== 'string' || request.length > maximumRequestLength) reject();
  let decoded: unknown;
  try {
    decoded = JSON.parse(request);
  } catch {
    reject();
  }
  if (!Array.isArray(decoded)) reject();
  if (decoded[0] === 'apply') return compareApplication(decoded);
  if (decoded[0] === 'output') return compareOutput(decoded);
  if (decoded[0] === 'range' || decoded[0] === 'summary-range') return compareRange(decoded);
  if (decoded.length !== 4) reject();
  const [stagedFields, stagedNote, metricKey, saved] = decoded;
  if ((metricKey !== null && !isMetricKey(metricKey)) || typeof saved !== 'boolean') reject();
  const draft = projectedDraft(stagedFields, stagedNote);
  const next = metricKey === null
    ? toggleAutomationComposerNote(draft, saved)
    : toggleAutomationComposerField(draft, metricKey, saved);
  if (next.fields.size > maximumStagedFields) reject();
  const orderedFields = [...next.fields].sort(([left], [right]) => left - right);
  return JSON.stringify([orderedFields, next.note ?? null, isAutomationComposerDraftEmpty(next)]);
}
