import { anchoredCadenceIndex } from './automation-cadence.js';
import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type Unit = 'day' | 'week' | 'month';
type CivilOccurrence = readonly [epochDay: number, millis: number];
const dayMillis = 86_400_000;
const maxEpochDay = 100_000_000;

function isEpochDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= maxEpochDay;
}

function isMillis(value: unknown): value is number {
  return isAutomationRefreshTimestamp(value) && Number.isInteger(value);
}

function isOccurrence(value: unknown): value is CivilOccurrence {
  return Array.isArray(value) && value.length === 2 && isEpochDay(value[0]) && isMillis(value[1]);
}

function monthIndex(date: Date): number {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function monthDayFromAnchor(anchor: Date, offset: number): number {
  const day = anchor.getUTCDate();
  const target = new Date(anchor.getTime());
  target.setUTCMonth(anchor.getUTCMonth() + offset + 1, 0);
  const lastDay = target.getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime() / dayMillis;
}

/** Compute anchored civil days in UTC. The native port resolves each day at the configured wall time. */
function candidateDays(savedAnchor: number, today: number, unit: Unit, stride: number, weekday: number): (number | null)[] {
  const savedDate = new Date(savedAnchor * dayMillis);
  const isoWeekday = savedDate.getUTCDay() || 7;
  const anchor = unit === 'week' ? savedAnchor + (weekday - isoWeekday + 7) % 7 : savedAnchor;
  const periodDays = unit === 'week' ? 7 : 1;
  const elapsed = unit === 'month'
    ? monthIndex(new Date(today * dayMillis)) - monthIndex(savedDate)
    : Math.floor((today - anchor) / periodDays);
  const index = anchoredCadenceIndex(elapsed, stride);
  const dayAt = (candidate: number) => unit === 'month'
    ? monthDayFromAnchor(savedDate, candidate * stride)
    : anchor + candidate * stride * periodDays;
  return [index === 0 ? null : dayAt(index - 1), dayAt(index), dayAt(index + 1)];
}

/** Validate native wall-clock resolutions against independently computed civil candidates. */
export function compareAndroidAutomationCadence(request: readonly unknown[]): string | undefined {
  if (request.length !== 8) return undefined;
  const [, now, today, savedAnchor, unit, stride, weekday, rows] = request;
  if (!isMillis(now) || !isEpochDay(today) || !isEpochDay(savedAnchor) ||
      (unit !== 'day' && unit !== 'week' && unit !== 'month') ||
      typeof stride !== 'number' || !Number.isInteger(stride) || stride < 1 || stride > 2147483647 ||
      typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7 ||
      !Array.isArray(rows) || rows.length !== 3) return undefined;

  const [previousDay, currentDay, nextDay] = candidateDays(savedAnchor, today, unit, stride, weekday);
  const [previous, current, next] = rows;
  if (!isOccurrence(current) || current[0] !== currentDay || !isOccurrence(next) || next[0] !== nextDay) return undefined;
  if (previous === null ? previousDay !== null : !isOccurrence(previous) || previous[0] !== previousDay) return undefined;
  return JSON.stringify(current[1] > now ? [previous?.[1] ?? null, current[1]] : [current[1], next[1]]);
}
