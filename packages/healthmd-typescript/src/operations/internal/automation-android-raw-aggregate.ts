type Failure = [ownerDay: number, reason: number];
type Outcome = [successes: number, total: number, artifacts: number, cancelled: boolean,
  status: number | null, failures: Failure[]];

const maximumResults = 64;
const maximumFailures = 128;

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

function isFailure(value: unknown): value is Failure {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [day, reason] = value;
  return Number.isInteger(day) && day >= -365243219162 && day <= 365241780471 && isInt(reason) && reason >= 0;
}

function isOutcome(value: unknown): value is Outcome {
  if (!Array.isArray(value) || value.length !== 6) return false;
  const [successes, total, artifacts, cancelled, status, failures] = value;
  return isInt(successes) && isInt(total) && isInt(artifacts) && typeof cancelled === 'boolean' &&
    (status === null || isInt(status)) && Array.isArray(failures) &&
    failures.length <= maximumFailures && failures.every(isFailure);
}

/** Combine raw outcomes without losing the selected provider total or ordered failure details. */
export function compareAndroidRawAggregate(request: readonly unknown[]): string | undefined {
  if (request.length !== 3) return undefined;
  const [, selectedProviderCount, outcomes] = request;
  if ((selectedProviderCount !== null && !isInt(selectedProviderCount)) || !Array.isArray(outcomes) ||
      outcomes.length > maximumResults || !outcomes.every(isOutcome)) return undefined;

  let successCount = 0;
  let totalCount = 0;
  let artifactCount = 0;
  let wasCancelled = false;
  let lastStatus: number | null = null;
  const orderedFailures: Failure[] = [];
  for (const [successes, total, artifacts, cancelled, status, failures] of outcomes) {
    // Kotlin's Int sums wrap at 32 bits.
    successCount = (successCount + successes) | 0;
    totalCount = (totalCount + total) | 0;
    artifactCount = (artifactCount + artifacts) | 0;
    wasCancelled ||= cancelled;
    lastStatus = status ?? lastStatus;
    if (orderedFailures.length + failures.length > maximumFailures) return undefined;
    orderedFailures.push(...failures);
  }
  return JSON.stringify([
    successCount, selectedProviderCount ?? totalCount, artifactCount, wasCancelled, lastStatus, orderedFailures,
  ]);
}
