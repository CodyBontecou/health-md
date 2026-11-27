import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type OwnerDay = readonly [saved: number, resolved: number];

function isDays(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= 32 && value.every(isAutomationRefreshTimestamp);
}

function isOwnerDay(value: unknown): value is OwnerDay {
  return Array.isArray(value) && value.length === 2 && value.every(isAutomationRefreshTimestamp);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isCount(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

function normalize(days: number[]): number[] {
  return [...new Set(days)].sort((left, right) => left - right);
}

/** Compare journal dates and retry decisions using Foundation-resolved civil days. */
export function compareAppleAutomationPending(request: readonly unknown[]): string | undefined {
  if (request[1] === 'retained-disposition' && request.length === 6) {
    const [, , deviceLocked, completed, succeeded, total] = request;
    if (typeof deviceLocked !== 'boolean' || !isInteger(completed) || !isInteger(succeeded) ||
        !isInteger(total)) return undefined;
    if (deviceLocked) return JSON.stringify(['preservedDeviceLocked', true]);
    if (completed > 0 || succeeded > 0) return JSON.stringify(['preservedPartialSuccess', true]);
    return JSON.stringify([total > 0 ? 'preservedFailure' : 'preservedWithoutAttempt', false]);
  }
  if (request[1] === 'normalize' && request.length === 4) {
    const [, , residual, original] = request;
    if (!isDays(residual) || !isDays(original)) return undefined;
    return JSON.stringify([normalize(residual), normalize(original)]);
  }
  if (request[1] !== 'settle' || request.length !== 9) return undefined;
  const [, , requested, original, completed, terminal, cancelled, completedCount, total] = request;
  if (!Array.isArray(requested) || requested.length > 32 || !requested.every(isOwnerDay) || !isDays(original) ||
      (completed !== null && !isDays(completed)) || typeof terminal !== 'boolean' ||
      typeof cancelled !== 'boolean' || !Number.isSafeInteger(completedCount) || !isCount(total)) return undefined;

  if (!terminal && completed !== null) {
    const complete = new Set(completed);
    const unresolved = requested.map(([, day]) => day).filter(day => !complete.has(day));
    return JSON.stringify([unresolved.length === 0 ? 'clear' : 'retain', unresolved, original]);
  }
  if (!terminal && !cancelled && total > 0 && completedCount === total) {
    return JSON.stringify(['clear', [], original]);
  }
  // Older aggregate-only receipts cannot identify completed owner days.
  return JSON.stringify(['retain', requested.map(([saved]) => saved), original]);
}
