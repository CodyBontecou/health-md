import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type OwnerDay = readonly [saved: number, resolved: number];
type OccurrenceKind = 'completed-day' | 'today-refresh';
type PendingOccurrence = readonly [
  scheduled: boolean, fireSeconds: number | null, kind: OccurrenceKind, sameProfile: boolean, generation: number,
];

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

function isFireTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isReferenceDatePair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && isFireTime(value[0]) && isFireTime(value[1]);
}

function comparePendingAdmission(request: readonly unknown[]): string | undefined {
  const [, , mode, checks, timing] = request;
  if ((mode !== 'record-progress' && mode !== 'start-profile' && mode !== 'authorize-mac') ||
      !Array.isArray(checks) || checks.length < 1 || checks.length > 3 ||
      !checks.every(check => typeof check === 'boolean') ||
      (timing !== null && !isReferenceDatePair(timing))) return undefined;
  const refused = checks.indexOf(false);
  if (refused !== -1 && refused !== checks.length - 1) return undefined;

  if (mode === 'record-progress') {
    if (refused !== -1) return timing === null ? '[false]' : undefined;
    if (checks.length === 2 && timing === null) return '[true]';
    if (checks.length === 3 && timing !== null) return JSON.stringify([timing[0] === timing[1]]);
    return undefined;
  }
  if (mode === 'start-profile') {
    if (refused !== -1) return timing === null ? '[false]' : undefined;
    if (checks.length !== 3) return undefined;
    return JSON.stringify([timing === null || timing[0] <= timing[1]]);
  }

  // Connected Mac checks the import gate only after the job is due.
  if (refused === 0 || refused === 1) return timing === null ? '[false]' : undefined;
  if (timing !== null && timing[0] > timing[1]) return checks.length === 2 ? '[false]' : undefined;
  return checks.length === 3 ? JSON.stringify([checks[2]]) : undefined;
}

function compareScheduledRetention(request: readonly unknown[]): string | undefined {
  const [, , owner, period, boundary, refresh] = request;
  if (owner === 'unscheduled' || owner === 'invalidProfile') {
    if (period !== null || boundary !== null || refresh !== null) return undefined;
    return JSON.stringify([owner === 'unscheduled']);
  }
  if (owner !== 'currentProfile' && owner !== 'legacy') return undefined;
  if (period !== null) {
    if (!Array.isArray(period) || period.length !== 2 || !isFireTime(period[0]) ||
        (period[1] !== null && !isFireTime(period[1]))) return undefined;
    if (period[0] !== period[1]) return boundary === null && refresh === null ? '[false]' : undefined;
  }
  if (boundary !== null) {
    if (!isReferenceDatePair(boundary)) return undefined;
    if (boundary[0] <= boundary[1]) return refresh === null ? '[false]' : undefined;
  }
  if (refresh === null) return '[true]';
  if (refresh === 'unavailable') return '[false]';
  if (!isReferenceDatePair(refresh)) return undefined;
  return JSON.stringify([refresh[0] >= refresh[1]]);
}

function isOccurrenceKind(value: unknown): value is OccurrenceKind {
  return value === 'completed-day' || value === 'today-refresh';
}

function isPendingOccurrence(row: unknown): row is PendingOccurrence {
  return Array.isArray(row) && row.length === 5 && typeof row[0] === 'boolean' &&
    (row[1] === null || isFireTime(row[1])) && isOccurrenceKind(row[2]) &&
    typeof row[3] === 'boolean' && isInteger(row[4]);
}

/** Compare journal dates and retry decisions using Foundation-resolved civil days. */
export function compareAppleAutomationPending(request: readonly unknown[]): string | undefined {
  if (request[1] === 'admit-scheduled' && request.length === 5) {
    return comparePendingAdmission(request);
  }
  if (request[1] === 'retain-scheduled' && request.length === 6) {
    return compareScheduledRetention(request);
  }
  if (request[1] === 'fallback-state' && request.length === 5) {
    const [, , scheduled, attempted, timing] = request;
    if (typeof scheduled !== 'boolean' || typeof attempted !== 'boolean') return undefined;
    if (timing === null) return JSON.stringify([scheduled && attempted ? 'recovery' : 'ignored']);
    if (!scheduled || attempted || !Array.isArray(timing) || timing.length !== 3 ||
        !timing.every(isFireTime)) return undefined;
    const [fire, delay, now] = timing as [number, number, number];
    const deadline = fire + delay;
    if (!Number.isFinite(deadline)) return undefined;
    return JSON.stringify([deadline > now ? 'armed' : 'recovery']);
  }
  if (request[1] === 'existing-occurrence' && request.length === 6) {
    const [, , fire, kind, generation, rows] = request;
    if (!isFireTime(fire) || !isOccurrenceKind(kind) || !isInteger(generation) ||
        !Array.isArray(rows) || rows.length > 32 || !rows.every(isPendingOccurrence)) return undefined;
    const index = rows.findIndex(([scheduled, savedFire, savedKind, sameProfile, savedGeneration]) =>
      scheduled && savedFire === fire && savedKind === kind && sameProfile && savedGeneration === generation);
    return JSON.stringify([index === -1 ? null : index]);
  }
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
