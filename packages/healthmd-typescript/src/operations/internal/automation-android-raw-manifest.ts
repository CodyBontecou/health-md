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
  const selection = new Set(selected);
  const knownMetrics = new Set([...byType.values()].flat());
  const unknownSelection = selectedScope && selected.some(metric => !knownMetrics.has(metric));
  const incomplete = reports.some(([type, status]) => {
    if (!selectedScope) return status === 'READ_ERROR' || status === 'HISTORY_PERMISSION_MISSING';
    return status !== 'EXPORTED' && (byType.get(type)?.some(metric => selection.has(metric)) ?? false);
  });
  return unknownSelection || incomplete ? 'PARTIAL' : 'COMPLETE';
}

export function compareAndroidRawManifest(request: readonly unknown[]): string | undefined {
  const frame = readFrame(request, 128);
  if (!frame) return undefined;
  const { providerStatus, selectedScope, selected, byType, reports } = frame;
  return JSON.stringify([finalStatus(providerStatus, selectedScope, selected, byType, reports)]);
}

/** Normalize bounded provider reports before resolving the final manifest status. */
export function compareAndroidRawReportNormalization(request: readonly unknown[]): string | undefined {
  const frame = readFrame(request, 256);
  if (!frame) return undefined;
  const { providerStatus, selectedScope, selected, definitions, byType, reports } = frame;
  let incomplete = false;
  const retained = new Map<number, string>();
  for (const [type, status] of reports) {
    const prior = retained.get(type);
    if (!byType.has(type) || prior !== undefined) incomplete = true;
    if (prior === undefined || reportPrecedence.get(status)! > reportPrecedence.get(prior)!) retained.set(type, status);
  }
  const selection = new Set(selected);
  const normalized = definitions.map(([type, metrics]): Report => {
    const inScope = !selectedScope || metrics.some(metric => selection.has(metric));
    const status = retained.get(type) ?? 'NOT_SELECTED';
    return [type, status === 'NOT_SELECTED' && inScope ? 'READ_ERROR' : status];
  });
  const effective = incomplete && providerStatus !== 'FAILED' ? 'PARTIAL' : providerStatus;
  return JSON.stringify([effective, normalized, finalStatus(effective, selectedScope, selected, byType, normalized)]);
}
