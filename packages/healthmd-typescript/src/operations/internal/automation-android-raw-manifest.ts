import { decodeBase64 } from '../../encoding/base64-standard-decode.js';
import { decodeUtf8 } from '../../encoding/utf8.js';

type Definition = [type: number, metrics: number[]];
type Report = [type: number, status: string];

const providerStatuses = new Set(['FAILED', 'PARTIAL', 'COMPLETE']);
const reportPrecedence = new Map([
  'EXPORTED', 'HISTORY_PERMISSION_MISSING', 'READ_ERROR', 'PERMISSION_NOT_GRANTED',
  'FEATURE_UNAVAILABLE', 'UNSUPPORTED_BY_PROVIDER', 'NOT_SELECTED',
].map((status, rank) => [status, rank]));

function isRank(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 256;
}

function isMetricList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= 256 && value.every(isRank);
}

function isDefinition(value: unknown): value is Definition {
  return Array.isArray(value) && value.length === 2 && isRank(value[0]) && isMetricList(value[1]);
}

function isReport(value: unknown): value is Report {
  return Array.isArray(value) && value.length === 2 && isRank(value[0]) &&
    typeof value[1] === 'string' && reportPrecedence.has(value[1]);
}

function rawTypeSelection(selectedScope: boolean, selected: readonly number[]) {
  const selection = new Set(selected);
  return (metrics: readonly number[]) => !selectedScope || metrics.some(metric => selection.has(metric));
}

/** Select the declared type ranks to capture without moving provider names or metric IDs. */
export function selectAndroidRawTypeScope(request: readonly unknown[]): string | undefined {
  if (request.length !== 4) return undefined;
  const [, selectedScope, selected, definitions] = request;
  if (typeof selectedScope !== 'boolean' || !isMetricList(selected) ||
      !Array.isArray(definitions) || definitions.length === 0 || definitions.length > 128 ||
      !definitions.every(isDefinition) || definitions.reduce((count, [, metrics]) => count + metrics.length, 0) > 1024 ||
      new Set(definitions.map(([type]) => type)).size !== definitions.length) return undefined;
  const includes = rawTypeSelection(selectedScope, selected);
  return JSON.stringify([definitions.filter(([, metrics]) => includes(metrics)).map(([type]) => type)]);
}

/** Reduce stabilized provider reports to the native raw manifest terminal status. */
function readFrame(request: readonly unknown[], reportLimit: number) {
  if (request.length !== 6) return undefined;
  const [, providerStatus, selectedScope, selected, definitions, reports] = request;
  if (typeof providerStatus !== 'string' || !providerStatuses.has(providerStatus) ||
      typeof selectedScope !== 'boolean' || !isMetricList(selected) ||
      !Array.isArray(definitions) || definitions.length === 0 || definitions.length > 128 || !definitions.every(isDefinition) ||
      !Array.isArray(reports) || reports.length > reportLimit || !reports.every(isReport) ||
      definitions.reduce((count, [, metrics]) => count + metrics.length, 0) > 1024) return undefined;
  const byType = new Map(definitions);
  if (byType.size !== definitions.length) return undefined;
  return { providerStatus, selectedScope, selected, definitions, byType, reports };
}

function finalStatus(providerStatus: string, selectedScope: boolean, selected: number[], byType: Map<number, number[]>,
  reports: readonly Report[]): string {
  if (providerStatus === 'FAILED' || providerStatus === 'PARTIAL') return providerStatus;
  const includes = rawTypeSelection(selectedScope, selected);
  const knownMetrics = new Set([...byType.values()].flat());
  const unknownSelection = selectedScope && selected.some(metric => !knownMetrics.has(metric));
  const incomplete = reports.some(([type, status]) => {
    if (!selectedScope) return status === 'READ_ERROR' || status === 'HISTORY_PERMISSION_MISSING';
    const metrics = byType.get(type);
    return status !== 'EXPORTED' && metrics !== undefined && includes(metrics);
  });
  return unknownSelection || incomplete ? 'PARTIAL' : 'COMPLETE';
}

export function compareAndroidRawManifest(request: readonly unknown[]): string | undefined {
  const frame = readFrame(request, 128);
  if (!frame) return undefined;
  const { providerStatus, selectedScope, selected, byType, reports } = frame;
  return JSON.stringify([finalStatus(providerStatus, selectedScope, selected, byType, reports)]);
}

type Issue = [code: string, type: number | null];

function normalizeReports(frame: NonNullable<ReturnType<typeof readFrame>>, providerIssueTypes: number[]) {
  const { providerStatus, selectedScope, selected, definitions, byType, reports } = frame;
  let incomplete = false;
  const issues: Issue[] = [];
  const hasIssue = new Set(providerIssueTypes);
  const retained = new Map<number, string>();
  const winners = new Map<number, number>();
  for (const [index, [type, status]] of reports.entries()) {
    const prior = retained.get(type);
    if (prior !== undefined) {
      incomplete = true;
      issues.push(['duplicate_type_report', null]);
    }
    if (prior === undefined || reportPrecedence.get(status)! > reportPrecedence.get(prior)!) {
      retained.set(type, status);
      winners.set(type, index);
    }
  }
  const includes = rawTypeSelection(selectedScope, selected);
  for (const [type, metrics] of definitions) {
    const inScope = includes(metrics);
    const supplied = retained.get(type);
    if (inScope && (supplied === undefined || supplied === 'NOT_SELECTED')) {
      issues.push([supplied === undefined ? 'type_report_missing' : 'invalid_type_status', type]);
      hasIssue.add(type);
      retained.set(type, 'READ_ERROR');
    } else if (supplied === undefined) {
      retained.set(type, 'NOT_SELECTED');
    }
  }
  for (const type of retained.keys()) {
    if (!byType.has(type)) {
      incomplete = true;
      retained.delete(type);
      issues.push(['unknown_type_report', null]);
    }
  }
  for (const [type, status] of retained) {
    if (status !== 'EXPORTED' && status !== 'NOT_SELECTED' && !hasIssue.has(type)) {
      issues.push(['type_status_issue_missing', type]);
    }
  }
  if (providerStatus === 'PARTIAL') issues.push(['provider_partial_status', null]);
  const normalized = definitions.map(([type]): Report => [type, retained.get(type)!]);
  const effective = incomplete && providerStatus !== 'FAILED' ? 'PARTIAL' : providerStatus;
  return [effective, normalized, finalStatus(effective, selectedScope, selected, byType, normalized),
    issues, definitions.map(([type]) => winners.get(type) ?? null)] as const;
}

/** Normalize bounded provider reports before resolving the final manifest status. */
export function compareAndroidRawReportNormalization(request: readonly unknown[]): string | undefined {
  const frame = readFrame(request, 256);
  if (!frame) return undefined;
  const [effective, normalized, final] = normalizeReports(frame, []);
  return JSON.stringify([effective, normalized, final]);
}

/** Compare recovery issues as ordered codes and optional type ranks. */
function readReportIssues(request: readonly unknown[]) {
  if (request.length !== 7 || !isMetricList(request[6])) return undefined;
  const frame = readFrame(request.slice(0, 6), 256);
  if (!frame || !request[6].every(type => frame.byType.has(type))) return undefined;
  return normalizeReports(frame, request[6]);
}

export function compareAndroidRawReportIssues(request: readonly unknown[]): string | undefined {
  const result = readReportIssues(request);
  return result && JSON.stringify(result.slice(0, 4));
}

/** A bounded JSON projection of ranks, booleans and fixed status names in the byte channel. */
export function compareAndroidRawReportChunk(control: readonly unknown[], chunk: string): string | undefined {
  if (control.length !== 1) return undefined;
  const bytes = decodeBase64(chunk, 16 * 1024);
  if (!bytes) return undefined;
  const json = decodeUtf8(bytes);
  if (json === undefined) return undefined;
  let frame: unknown;
  try {
    frame = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!Array.isArray(frame)) return undefined;
  if (frame[0] === 'android-raw-type-scope-v1') return selectAndroidRawTypeScope(frame);
  if (frame[0] === 'android-raw-report-selection-v1') {
    const result = readReportIssues(frame);
    return result && JSON.stringify(result);
  }
  if (frame[0] === 'android-raw-report-issues') return compareAndroidRawReportIssues(frame);
  if (frame[0] === 'android-raw-manifest-status') return compareAndroidRawManifest(frame);
  return undefined;
}
