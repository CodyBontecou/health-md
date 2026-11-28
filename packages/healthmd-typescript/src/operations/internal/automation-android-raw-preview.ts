const providerFailures = new Map([
  ['RAW_PROVIDER_UNREGISTERED', 'RAW_UNSUPPORTED_PROVIDER'],
  ['RAW_ACCESS_DENIED', 'ACCESS_DENIED'],
  ['RAW_PREVIEW_FAILED', 'HEALTH_CONNECT_ERROR'],
]);
const artifactOutcomes = new Set(['complete', 'RAW_PARTIAL', 'RAW_FAILED_MANIFEST', 'RAW_NO_FINAL_STATUS']);
const latestEpochDay = 365241780471;

function isEpochDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= latestEpochDay;
}

function isProviderOutcome(value: unknown): value is string {
  return typeof value === 'string' && (artifactOutcomes.has(value) || providerFailures.has(value));
}

function previewAdmission(start: number, end: number, selectionRequired: boolean) {
  const requested = Math.max(0, Math.min(end - start + 1, 2147483647));
  const decision = end < start ? 'invalid-date-range' : selectionRequired ? 'selection-required' : 'ready';
  return { requested, decision };
}

/** Plan the query dates before a synthetic preview can open a provider. */
export function planAndroidRawPreviewRequest(request: readonly unknown[]): string | undefined {
  if (request.length !== 4) return undefined;
  const [, start, end, selectionRequired] = request;
  if (!isEpochDay(start) || !isEpochDay(end) || typeof selectionRequired !== 'boolean') return undefined;
  const { requested, decision } = previewAdmission(start, end, selectionRequired);
  if (decision !== 'ready') return JSON.stringify([decision, requested, null]);
  if (end === latestEpochDay) return undefined;
  return JSON.stringify([decision, requested, [start, end + 1]]);
}

/** Reduce the native raw preview outcomes without reading artifact content. */
export function compareAndroidRawPreview(request: readonly unknown[]): string | undefined {
  if (request.length !== 5) return undefined;
  const [, start, end, selectionRequired, outcomes] = request;
  if (!isEpochDay(start) || !isEpochDay(end) || typeof selectionRequired !== 'boolean' ||
      (outcomes !== null && (!Array.isArray(outcomes) || outcomes.length === 0 || outcomes.length > 64 ||
        !outcomes.every(isProviderOutcome)))) return undefined;

  const { requested, decision } = previewAdmission(start, end, selectionRequired);
  const refused = (reason: string, issue: string) => JSON.stringify([requested, 0, reason, [issue], 0, [1, start, start]]);
  if (decision === 'invalid-date-range') return refused('UNKNOWN', 'RAW_INVALID_DATE_RANGE');
  if (decision === 'selection-required') return refused('NO_HEALTH_DATA', 'RAW_SELECTION_REQUIRED');
  if (outcomes === null) return refused('RAW_UNSUPPORTED_PROVIDER', 'RAW_PROVIDER_UNAVAILABLE');

  let files = 0;
  let failure: string | null = null;
  const issues: string[] = [];
  for (const outcome of outcomes) {
    if (artifactOutcomes.has(outcome)) files++;
    else failure ??= providerFailures.get(outcome) ?? null;
    if (outcome !== 'complete') issues.push(outcome);
  }
  return JSON.stringify([requested, files === 0 ? 0 : requested, files === 0 ? failure : null,
    issues, files, [requested, start, end]]);
}
