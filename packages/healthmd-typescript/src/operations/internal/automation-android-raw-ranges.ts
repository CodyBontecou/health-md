const maximumOwnerDates = 64;

function isEpochDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -365243219162 && value <= 365241780471;
}

/** Compare the provider's contiguous range plan and the number of ranges reached. */
export function compareAndroidScheduledRawRanges(request: readonly unknown[]): string | undefined {
  if (request.length !== 3) return undefined;
  const [, ownerDays, cancellationOutcomes] = request;
  if (!Array.isArray(ownerDays) || ownerDays.length > maximumOwnerDates || !ownerDays.every(isEpochDay) ||
      !Array.isArray(cancellationOutcomes) || cancellationOutcomes.length > maximumOwnerDates ||
      !cancellationOutcomes.every(value => typeof value === 'boolean')) return undefined;

  const ranges: [start: number, end: number][] = [];
  for (const day of [...new Set(ownerDays)].sort((left, right) => left - right)) {
    const previous = ranges[ranges.length - 1];
    if (previous && day === previous[1] + 1) previous[1] = day;
    else ranges.push([day, day]);
  }

  if (cancellationOutcomes.length > ranges.length) return undefined;
  const cancelled = cancellationOutcomes.indexOf(true);
  return JSON.stringify([ranges, cancelled < 0 ? ranges.length : cancelled + 1]);
}
