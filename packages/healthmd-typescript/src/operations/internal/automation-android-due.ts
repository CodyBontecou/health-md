import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type Boundary = readonly [millis: number, day: number];
type Pending = readonly [id: string, fireMillis: number, ownerDays: readonly number[], refreshMillis: number | null];
type Due = [fireMillis: number, ownerDays: number[], pendingIndex: number | null, refreshMillis: number | null];

const minEpochDay = -365243219162;
const maxEpochDay = 365241780471;
const maxLookback = 30;

function isDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minEpochDay && value <= maxEpochDay;
}

function isMillis(value: unknown): value is number {
  return isAutomationRefreshTimestamp(value) && Number.isInteger(value);
}

function isOptionalMillis(value: unknown): value is number | null {
  return value === null || isMillis(value);
}

function isBoundary(value: unknown): value is Boundary | null {
  return value === null || (Array.isArray(value) && value.length === 2 && isMillis(value[0]) && isDay(value[1]));
}

function isPending(value: unknown): value is Pending {
  return Array.isArray(value) && value.length === 4 &&
    typeof value[0] === 'string' && value[0].length <= 128 && isMillis(value[1]) &&
    Array.isArray(value[2]) && value[2].length <= 31 && value[2].every(isDay) && isOptionalMillis(value[3]);
}

/** Select Android work from a native civil-calendar boundary and frozen pending groups. */
export function planAndroidAutomationDue(
  enabled: boolean,
  today: number,
  lookback: number,
  boundary: Boundary | null,
  lastSuccess: number | null,
  refresh: number | null,
  pending: readonly Pending[],
): Due | null {
  if (!enabled) return null;

  const groups = pending.map(([id, fire, days, slot], index) => ({
    id, fire, days: [...new Set(days)].sort((left, right) => left - right), slot, index,
  }));
  groups.sort((left, right) =>
    (left.fire < right.fire ? -1 : left.fire > right.fire ? 1 : 0) ||
    (left.days[0] ?? maxEpochDay + 1) - (right.days[0] ?? maxEpochDay + 1) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  for (const { fire, days, slot, index } of groups) {
    const eligible = slot === null ? days.filter(day => day < today) : days;
    if (eligible.length > 0) return [fire, eligible, index, slot];
  }

  if (boundary !== null && (lastSuccess === null || lastSuccess < boundary[0])) {
    const days = Array.from({ length: lookback }, (_, offset) => boundary[1] - lookback + offset);
    if (refresh !== null) days.push(today);
    return [boundary[0], days, null, refresh];
  }
  return refresh === null ? null : [refresh, [today], null, refresh];
}

/** Closed comparison for staged synthetic snapshots. Calendar resolution and dispatch stay native. */
export function compareAndroidAutomationDue(request: readonly unknown[]): string | undefined {
  if (request.length !== 8) return undefined;
  const [, enabled, today, lookback, boundary, lastSuccess, refresh, pending] = request;
  if (typeof enabled !== 'boolean' || !isDay(today) ||
      typeof lookback !== 'number' || !Number.isInteger(lookback) || lookback < 1 || lookback > maxLookback ||
      !isBoundary(boundary) || (boundary !== null && (boundary[1] > today || boundary[1] - lookback < minEpochDay)) ||
      !isOptionalMillis(lastSuccess) || !isOptionalMillis(refresh) ||
      !Array.isArray(pending) || pending.length > 32 || !pending.every(isPending)) {
    return undefined;
  }
  return JSON.stringify(planAndroidAutomationDue(enabled, today, lookback, boundary, lastSuccess, refresh, pending));
}
