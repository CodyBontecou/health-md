const maximumDates = 64;
const maximumCount = 2147483647;

function isDateList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= maximumDates && value.every(day =>
    Number.isInteger(day) && day >= -365243219162 && day <= 365241780471);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximumCount;
}

/** Compare the synthetic date projection of Android's acknowledgement and retry policy. */
export function compareAndroidAutomationResidual(request: readonly unknown[]): string | undefined {
  if (request.length !== 12) return undefined;
  const [, raw, api, success, total, attempted, remaining, apiRetry, folderRetry,
    driveRetry, freshRetry, failures] = request;
  if (typeof raw !== 'boolean' || typeof api !== 'boolean' || !isCount(success) || !isCount(total) ||
      !isDateList(attempted) || !isDateList(remaining) || !isDateList(apiRetry) || !isDateList(folderRetry) ||
      !isDateList(driveRetry) || !isDateList(freshRetry) || !isDateList(failures)) return undefined;

  const attemptedDays = new Set(attempted);
  if (raw) return JSON.stringify([...attemptedDays]);

  const failedDays = new Set(failures);
  // A Drive journal may survive successful publication until history is recorded.
  const unresolvedDriveDays = driveRetry.filter(day => success === 0 || failedDays.has(day));
  const explicit = [...new Set([...remaining, ...apiRetry, ...folderRetry, ...unresolvedDriveDays, ...freshRetry])]
    .filter(day => attemptedDays.has(day));
  if (explicit.length > 0 || success >= total) return JSON.stringify(explicit);
  if (success === 0 || api) return JSON.stringify([...attemptedDays]);

  const processedCount = success + failedDays.size;
  if (processedCount > maximumCount) return undefined;
  const processed = attempted.slice(0, processedCount);
  const successful = new Set(processed.filter(day => !failedDays.has(day)));
  return JSON.stringify([...attemptedDays].filter(day => !successful.has(day)));
}
