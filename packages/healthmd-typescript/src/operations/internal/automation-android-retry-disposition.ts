function isAttemptCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

/** Compare the native WorkManager outcome after a scheduled export has failed. */
export function compareAndroidRetryDisposition(request: readonly unknown[]): string | undefined {
  if (request.length !== 8) return undefined;
  const [, persisted, generationMatches, driveReauthorization, hasCompletedDay, raw, attempt, limit] = request;
  if (typeof persisted !== 'boolean' || typeof generationMatches !== 'boolean' ||
      typeof driveReauthorization !== 'boolean' || typeof hasCompletedDay !== 'boolean' ||
      typeof raw !== 'boolean' || !isAttemptCount(attempt) || !isAttemptCount(limit) || limit === 0) return undefined;

  if (!persisted) return JSON.stringify([generationMatches ? 'retry' : 'success']);
  if (driveReauthorization) return JSON.stringify(['failure']);
  if (!hasCompletedDay && raw) return JSON.stringify(['success']);
  return JSON.stringify([attempt < limit ? 'retry' : 'failure']);
}
