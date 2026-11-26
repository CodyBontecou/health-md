const maximumDates = 64;
const maximumCount = 2147483647;

function isDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= 365241780471;
}

function isDateList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= maximumDates && value.every(isDay);
}

type RetryEntry = [day: number, operation: number];

function isOperationLabel(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3 * maximumDates;
}

function isRetryMap(value: unknown): value is RetryEntry[] {
  return Array.isArray(value) && value.length <= maximumDates &&
    value.every(entry => Array.isArray(entry) && entry.length === 2 && isDay(entry[0]) && isOperationLabel(entry[1])) &&
    new Set(value.map(([day]) => day)).size === value.length;
}

/** Group unresolved dates by the saved operation's frame-local identity. */
export function compareAndroidAutomationResidualGroups(request: readonly unknown[]): string | undefined {
  if (request.length !== 9) return undefined;
  const [, raw, refresh, remaining, fresh, api, folder, drive, fallback] = request;
  if (typeof raw !== 'boolean' || (refresh !== null && !isDay(refresh)) ||
      !isDateList(remaining) || new Set(remaining).size !== remaining.length || !isDateList(fresh) ||
      !isRetryMap(api) || !isRetryMap(folder) || !isRetryMap(drive) ||
      (fallback !== null && !isOperationLabel(fallback))) return undefined;

  const operationByDay = new Map([...api, ...folder, ...drive]);
  const freshDays = new Set(fresh);
  const groups = new Map<number | null, number[]>();
  for (const day of [...remaining].sort((left, right) => left - right)) {
    if (raw && day === refresh) continue;
    const operation = freshDays.has(day) ? null : operationByDay.get(day) ?? fallback;
    const days = groups.get(operation);
    if (days) days.push(day);
    else groups.set(operation, [day]);
  }
  return JSON.stringify([...groups].map(([operation, days]) => [
    operation, days, refresh !== null && days.includes(refresh),
  ]));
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
