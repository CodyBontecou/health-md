type Definition = [type: number, metrics: number[]];
type Report = [type: number, status: string];

const providerStatuses = new Set(['FAILED', 'PARTIAL', 'COMPLETE']);
const reportStatuses = new Set([
  'EXPORTED', 'NOT_SELECTED', 'PERMISSION_NOT_GRANTED', 'FEATURE_UNAVAILABLE',
  'HISTORY_PERMISSION_MISSING', 'READ_ERROR', 'UNSUPPORTED_BY_PROVIDER',
]);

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
    typeof value[1] === 'string' && reportStatuses.has(value[1]);
}

/** Reduce stabilized provider reports to the native raw manifest terminal status. */
export function compareAndroidRawManifest(request: readonly unknown[]): string | undefined {
  if (request.length !== 6) return undefined;
  const [, providerStatus, selectedScope, selected, definitions, reports] = request;
  if (typeof providerStatus !== 'string' || !providerStatuses.has(providerStatus) ||
      typeof selectedScope !== 'boolean' || !isMetricList(selected) ||
      !Array.isArray(definitions) || definitions.length === 0 || definitions.length > 128 || !definitions.every(isDefinition) ||
      !Array.isArray(reports) || reports.length > 128 || !reports.every(isReport) ||
      definitions.reduce((count, [, metrics]) => count + metrics.length, 0) > 1024) return undefined;
  const byType = new Map(definitions);
  if (byType.size !== definitions.length) return undefined;
  if (providerStatus === 'FAILED' || providerStatus === 'PARTIAL') return JSON.stringify([providerStatus]);

  const selection = new Set(selected);
  const knownMetrics = new Set(definitions.flatMap(([, metrics]) => metrics));
  const unknownSelection = selectedScope && selected.some(metric => !knownMetrics.has(metric));
  const incomplete = reports.some(([type, status]) => {
    if (!selectedScope) return status === 'READ_ERROR' || status === 'HISTORY_PERMISSION_MISSING';
    return status !== 'EXPORTED' && (byType.get(type)?.some(metric => selection.has(metric)) ?? false);
  });
  return JSON.stringify([unknownSelection || incomplete ? 'PARTIAL' : 'COMPLETE']);
}
