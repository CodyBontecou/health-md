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
import { compareAndroidRawPreview, planAndroidRawPreviewRequest } from './automation-android-raw-preview.js';
import { compareAndroidRawPreviewBytes, compareAndroidRawPreviewWindow, planAndroidRawPreviewWindows } from './automation-android-raw-preview-bytes.js';
import {
  compareAndroidRawManifest, compareAndroidRawReportChunk, compareAndroidRawReportIssues, compareAndroidRawReportNormalization,
} from './automation-android-raw-manifest.js';
import { compareAndroidRawProviderTermination } from './automation-android-raw-termination.js';
import { compareAndroidRawRangeAdmission } from './automation-android-raw-range-admission.js';
import { compareAndroidRawManifestAccounting, compareAndroidRawManifestAccountingRanks } from './automation-android-raw-accounting.js';
import { compareAndroidRefreshSettlement } from './automation-android-refresh-settlement.js';
import { compareAppleAutomationDue } from './automation-apple-due.js';
import {
  applyAutomationComposerDraft,
  isAutomationComposerDraftEmpty,
  toggleAutomationComposerField,
  toggleAutomationComposerNote,
} from './automation-composer-draft.js';
import type { AutomationComposerDraft } from './automation-composer-draft.js';
import { projectAutomationOutputFrame } from './automation-output-choices.js';
import { evaluateAutomationRefresh, isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';
import { compareAutomationScheduleDraft } from './automation-schedule-draft.js';
import { decodeAutomationScheduleClock } from './automation-schedule-clock.js';
import { projectScheduleWeekdayEdit } from './automation-schedule-weekday.js';
import { projectAutomationTodayPolicy } from './automation-today-policy.js';
import { projectAutomationRangeFrame, projectAutomationTimingFrame } from './automation-schedule-presentation-frame.js';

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
  const result = projectAutomationOutputFrame(decoded);
  if (!result) reject();
  return JSON.stringify([result.metrics ?? null, result.formats ?? null, result.note ?? null]);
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
export function compareAutomationComposerDraft(request: unknown, chunk = ''): string {
  if (typeof request !== 'string' || request.length > maximumRequestLength) reject();
  let decoded: unknown;
  try {
    decoded = JSON.parse(request);
  } catch {
    reject();
  }
  if (!Array.isArray(decoded)) reject();
  if (decoded[0] === 'android-raw-preview-window-v1') return compareAndroidRawPreviewWindow(decoded, chunk) ?? reject();
  if (decoded[0] === 'android-raw-preview-window-v2') return planAndroidRawPreviewWindows(decoded, chunk) ?? reject();
  if (decoded[0] === 'android-raw-manifest-accounting-ranks-v1') return compareAndroidRawManifestAccountingRanks(decoded, chunk) ?? reject();
  if (decoded[0] === 'android-raw-report-chunk-v1') return compareAndroidRawReportChunk(decoded, chunk) ?? reject();
  if (chunk !== '') reject();
  if (decoded[0] === 'apply') return compareApplication(decoded);
  if (decoded[0] === 'output' || decoded[0] === 'summary-output') return compareOutput(decoded);
  if (decoded[0] === 'range' || decoded[0] === 'summary-range' || decoded[0] === 'timing') {
    const result = decoded[0] === 'timing' ? projectAutomationTimingFrame(decoded) : projectAutomationRangeFrame(decoded);
    if (!result) reject();
    return JSON.stringify(result);
  }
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
  if (decoded[0] === 'android-raw-preview-request') return planAndroidRawPreviewRequest(decoded) ?? reject();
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
  if (decoded[0] === 'schedule-clock-edit') {
    if (decoded.length !== 3 || !decodeAutomationScheduleClock(decoded[1])) reject();
    const selection = decodeAutomationScheduleClock(decoded[2]);
    return selection ? JSON.stringify(selection) : reject();
  }
  if (decoded[0] === 'schedule-weekday-edit') {
    if (decoded.length !== 3) reject();
    const result = projectScheduleWeekdayEdit(decoded[1], decoded[2]);
    return result ? JSON.stringify(result) : reject();
  }
  if (decoded[0] === 'schedule-today-edit' && decoded.length === 3) {
    const result = projectAutomationTodayPolicy(decoded[1], decoded[2]);
    return result ? JSON.stringify(result) : reject();
  }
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
