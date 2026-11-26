import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

function isOptionalDay(value: unknown): value is number | null {
  return value === null || isAutomationRefreshTimestamp(value);
}

function isDaySequence(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= 32 && value.every((day, index) =>
    isAutomationRefreshTimestamp(day) && (index === 0 || day > value[index - 1]));
}

function selectDays(start: number | null, end: number | null, days: number[]): string | undefined {
  if (start === null || end === null || start > end) return '[]';
  if (days[0] !== start) return undefined;
  return JSON.stringify(days.filter(day => day <= end));
}

/** Select fresh and catch-up windows over Foundation's bounded civil-day sequences. */
export function compareAppleAutomationWindow(request: readonly unknown[]): string | undefined {
  if (request[1] === 'today-refresh' && request.length === 3 && isAutomationRefreshTimestamp(request[2])) {
    return JSON.stringify([request[2]]);
  }
  if (request[1] === 'completed-day' && request.length === 7) {
    const [, , oldest, yesterday, fireDay, includeToday, days] = request;
    if (!isOptionalDay(oldest) || !isOptionalDay(yesterday) || !isOptionalDay(fireDay) ||
        typeof includeToday !== 'boolean' || !isDaySequence(days)) return undefined;
    return selectDays(oldest, includeToday ? fireDay : yesterday, days);
  }
  if (request[1] === 'catch-up' && request.length === 8) {
    const [, , oldest, newest, covered, after, oldestDays, afterDays] = request;
    if (!isAutomationRefreshTimestamp(oldest) || !isAutomationRefreshTimestamp(newest) ||
        !isAutomationRefreshTimestamp(covered) || oldest > newest || !isOptionalDay(after) ||
        !isDaySequence(oldestDays) || !isDaySequence(afterDays)) return undefined;
    if (covered >= newest) {
      return after === null && oldestDays.length === 0 && afterDays.length === 0 ? '[]' : undefined;
    }
    if (after === null || after <= covered) return undefined;
    return after > oldest ? selectDays(after, newest, afterDays) : selectDays(oldest, newest, oldestDays);
  }
  return undefined;
}
