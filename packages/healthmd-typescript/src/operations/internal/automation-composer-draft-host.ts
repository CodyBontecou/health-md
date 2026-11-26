import { compareAppleAutomationPending } from './automation-apple-pending.js';
import { compareAppleAutomationWindow } from './automation-apple-window.js';
import { compareAppleAutomationCadence } from './automation-apple-cadence.js';
import { compareAndroidAutomationCadence } from './automation-android-cadence.js';
import { compareAndroidAutomationDue } from './automation-android-due.js';
import { compareAndroidAutomationResidual, compareAndroidAutomationResidualGroups } from './automation-android-residual.js';
import { compareAndroidRetryCheckpoint } from './automation-android-retry-checkpoint.js';
import { compareAndroidRetryDisposition } from './automation-android-retry-disposition.js';
import { compareAndroidScheduledRawRanges } from './automation-android-raw-ranges.js';
import { compareAndroidRawAggregate } from './automation-android-raw-aggregate.js';
import { compareAndroidRawProviderSelection } from './automation-android-raw-providers.js';
import { compareAndroidRawPreview } from './automation-android-raw-preview.js';
import { compareAndroidRawPreviewBytes } from './automation-android-raw-preview-bytes.js';
import { compareAndroidRawManifest, compareAndroidRawReportIssues, compareAndroidRawReportNormalization } from './automation-android-raw-manifest.js';
import { compareAndroidRawProviderTermination } from './automation-android-raw-termination.js';
import { compareAndroidRawRangeAdmission } from './automation-android-raw-range-admission.js';
import { compareAndroidRawManifestAccounting } from './automation-android-raw-accounting.js';
import { compareAndroidRefreshSettlement } from './automation-android-refresh-settlement.js';
import { compareAppleAutomationDue } from './automation-apple-due.js';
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
import { evaluateAutomationRefresh, isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';
import { compareAutomationScheduleDraft } from './automation-schedule-draft.js';
import { isAutomationTimingUnit, projectAutomationTiming } from './automation-timing-presentation.js';
import type { AutomationTimingSchedule } from './automation-timing-presentation.js';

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

function compareTiming(decoded: readonly unknown[]): string {
  if (decoded.length !== 4) reject();
  const [, style, platform, frame] = decoded;
  if ((style !== 'summary' && style !== 'composer') || (platform !== 'apple' && platform !== 'android')) reject();
  let schedule: AutomationTimingSchedule | null = null;
  if (frame !== null) {
    if (!Array.isArray(frame) || frame.length !== 7) reject();
    const [hour, weekday, isEnabled, refreshMinutes, kind, unit, count] = frame;
    if (typeof hour !== 'number' || typeof weekday !== 'number' || typeof isEnabled !== 'boolean' ||
        (refreshMinutes !== null && typeof refreshMinutes !== 'number')) reject();
    const settings = { hour, weekday, isEnabled, refreshMinutes };
    if (platform === 'apple' && (kind === 'daily' || kind === 'weekly')) {
      if (unit !== null || count !== null) reject();
      schedule = { ...settings, platform, cadence: { kind } };
    } else {
      if (!isAutomationTimingUnit(unit) || typeof count !== 'number') reject();
      if (platform === 'apple' && kind === 'custom') schedule = { ...settings, platform, cadence: { kind, unit, count } };
      else if (platform === 'android' && kind === null) schedule = { ...settings, platform, cadence: { unit, count } };
      else reject();
    }
  }
  const result = projectAutomationTiming(style, schedule);
  if (!result) reject();
  const detail = 'period' in result ? result.period : 'weekday' in result ? result.weekday :
    'unit' in result ? result.unit : null;
  return JSON.stringify([result.kind, result.paused, result.emphasis, detail, 'count' in result ? result.count : null]);
}

function compareRefreshOccurrence(decoded: readonly unknown[]): string {
  if (decoded.length !== 4) reject();
  const [, input, today, tomorrow] = decoded;
  if (!Array.isArray(input) || input.length !== 7 || !Array.isArray(today) || today.length > 48 ||
      (tomorrow !== null && !isAutomationRefreshTimestamp(tomorrow))) reject();
  const [now, preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis] = input;
  if (typeof preferredMinuteOfDay !== 'number' || typeof intervalMinutes !== 'number' ||
      typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' || !isAutomationRefreshTimestamp(now) ||
      (enabledAtMillis !== null && !isAutomationRefreshTimestamp(enabledAtMillis)) ||
      (lastSuccessMillis !== null && !isAutomationRefreshTimestamp(lastSuccessMillis))) reject();
  if ((!enabled || !refreshEnabled) && (today.length !== 0 || tomorrow !== null)) reject();
  let offset = 0;
  const result = evaluateAutomationRefresh(
    { preferredMinuteOfDay, intervalMinutes, enabled, refreshEnabled, enabledAtMillis, lastSuccessMillis },
    now,
    { resolve(day) {
      if (day === 'tomorrow') return tomorrow;
      const slot: unknown = today[offset++];
      if (slot !== null && !isAutomationRefreshTimestamp(slot)) reject();
      return slot;
    } },
  );
  if (!result || offset !== today.length) reject();
  return JSON.stringify([result.nextMillis, result.dueMillis]);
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
  if (decoded[0] === 'timing') return compareTiming(decoded);
  if (decoded[0] === 'apple-pending-dates') return compareAppleAutomationPending(decoded) ?? reject();
  if (decoded[0] === 'apple-export-window') return compareAppleAutomationWindow(decoded) ?? reject();
  if (decoded[0] === 'apple-scheduled-cadence') return compareAppleAutomationCadence(decoded) ?? reject();
  if (decoded[0] === 'apple-scheduled-due') return compareAppleAutomationDue(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-cadence') return compareAndroidAutomationCadence(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-due') return compareAndroidAutomationDue(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-residual') return compareAndroidAutomationResidual(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-residual-groups') return compareAndroidAutomationResidualGroups(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-retry-checkpoint') return compareAndroidRetryCheckpoint(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-retry-disposition') return compareAndroidRetryDisposition(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-raw-ranges') return compareAndroidScheduledRawRanges(decoded) ?? reject();
  if (decoded[0] === 'android-raw-result-aggregate') return compareAndroidRawAggregate(decoded) ?? reject();
  if (decoded[0] === 'android-raw-provider-selection') return compareAndroidRawProviderSelection(decoded) ?? reject();
  if (decoded[0] === 'android-raw-preview-summary') return compareAndroidRawPreview(decoded) ?? reject();
  if (decoded[0] === 'android-raw-preview-bytes') return compareAndroidRawPreviewBytes(decoded) ?? reject();
  if (decoded[0] === 'android-raw-manifest-status') return compareAndroidRawManifest(decoded) ?? reject();
  if (decoded[0] === 'android-raw-report-normalization') return compareAndroidRawReportNormalization(decoded) ?? reject();
  if (decoded[0] === 'android-raw-report-issues') return compareAndroidRawReportIssues(decoded) ?? reject();
  if (decoded[0] === 'android-raw-provider-termination') return compareAndroidRawProviderTermination(decoded) ?? reject();
  if (decoded[0] === 'android-raw-range-admission') return compareAndroidRawRangeAdmission(decoded) ?? reject();
  if (decoded[0] === 'android-raw-manifest-accounting') return compareAndroidRawManifestAccounting(decoded) ?? reject();
  if (decoded[0] === 'android-scheduled-refresh-settlement') return compareAndroidRefreshSettlement(decoded) ?? reject();
  if (decoded[0] === 'refresh-occurrence') return compareRefreshOccurrence(decoded);
  if (decoded[0] === 'schedule-edit') return compareAutomationScheduleDraft(decoded) ?? reject();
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
