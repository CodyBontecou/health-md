import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type Candidate = readonly [fireMillis: number, matchesCalendar: boolean];
type ProfileCandidate = readonly [fireMillis: number, matchesCalendar: boolean, hasOwnerDates: boolean];

function isOptionalMillis(value: unknown): value is number | null {
  return value === null || isAutomationRefreshTimestamp(value);
}

function isCandidate(value: unknown): value is Candidate | null {
  return value === null || (Array.isArray(value) && value.length === 2 &&
    isAutomationRefreshTimestamp(value[0]) && typeof value[1] === 'boolean');
}

function isProfileCandidate(value: unknown): value is ProfileCandidate | null {
  return value === null || (Array.isArray(value) && value.length === 3 &&
    isAutomationRefreshTimestamp(value[0]) && typeof value[1] === 'boolean' && typeof value[2] === 'boolean');
}

/** Select eligible Apple occurrences from civil-calendar facts captured by the native scheduler. */
export function compareAppleAutomationDue(request: readonly unknown[]): string | undefined {
  if (request.length !== 10) return undefined;
  const [, mode, enabled, refreshEnabled, now, enabledAt, lastCompleted, lastRefresh, completed, refresh] = request;
  if ((mode !== 'legacy' && mode !== 'profile') || typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' ||
      !isAutomationRefreshTimestamp(now) || !isOptionalMillis(enabledAt) || !isOptionalMillis(lastCompleted) ||
      !isOptionalMillis(lastRefresh) || !isProfileCandidate(completed) || !isCandidate(refresh) ||
      (mode === 'legacy' && lastCompleted !== null)) return undefined;
  if (!enabled) return '[]';

  const due: [kind: 'completed-day' | 'today-refresh', fireMillis: number][] = [];
  const eligible = (fire: number, matches: boolean) => matches && fire <= now && (enabledAt === null || fire > enabledAt);
  if (completed !== null && eligible(completed[0], completed[1]) &&
      (mode === 'legacy' || (completed[2] && (lastCompleted === null || completed[0] > lastCompleted)))) {
    due.push(['completed-day', completed[0]]);
  }
  if (refreshEnabled && refresh !== null && eligible(...refresh) && (lastRefresh === null || refresh[0] > lastRefresh)) {
    due.push(['today-refresh', refresh[0]]);
  }
  // Preserve native kind order when two occurrences share the same fire time.
  return JSON.stringify(due.sort((first, second) => first[1] - second[1]));
}
