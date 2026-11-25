import { automationDayPeriod } from './automation-sentence.js';
import type { AutomationDayPeriod } from './automation-sentence.js';

export type AutomationTimingUnit = 'day' | 'week' | 'month';
type Interval = { readonly unit: AutomationTimingUnit; readonly count: number };
export type AutomationTimingSchedule = {
  readonly hour: number;
  readonly weekday: number;
  readonly isEnabled: boolean;
  readonly refreshMinutes: number | null;
} & (
  | { readonly platform: 'apple'; readonly cadence:
      { readonly kind: 'daily' | 'weekly' } | ({ readonly kind: 'custom' } & Interval) }
  | { readonly platform: 'android'; readonly cadence: Interval }
);

export type AutomationTimingPresentation = {
  readonly paused: boolean;
  readonly emphasis: 'none' | 'paused' | 'clock' | 'weekday' | 'refresh-interval';
} & (
  | { readonly kind: 'manual' | 'monthly' }
  | { readonly kind: 'daily'; readonly period: AutomationDayPeriod }
  | { readonly kind: 'weekly'; readonly weekday: number }
  | ({ readonly kind: 'custom' } & Interval)
  | { readonly kind: 'refresh'; readonly unit: 'minute' | 'hour'; readonly count: number }
);

export function isAutomationTimingUnit(unit: unknown): unit is AutomationTimingUnit {
  return unit === 'day' || unit === 'week' || unit === 'month';
}

function validInterval(interval: Interval, limit: number): boolean {
  return isAutomationTimingUnit(interval.unit) && Number.isSafeInteger(interval.count) &&
    interval.count >= 1 && interval.count <= limit;
}

/** Selects the native timing phrase and emphasis, leaving clock, weekday and plural formatting to the host. */
export function projectAutomationTiming(
  style: 'composer' | 'summary',
  schedule: AutomationTimingSchedule | null,
): AutomationTimingPresentation | undefined {
  if (style !== 'composer' && style !== 'summary') return undefined;
  if (schedule === null) return { kind: 'manual', paused: false, emphasis: 'none' };
  const { platform, cadence, isEnabled, hour, weekday, refreshMinutes } = schedule;
  if (typeof isEnabled !== 'boolean' || !Number.isSafeInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isSafeInteger(weekday) || weekday < 1 || weekday > 7 ||
      (refreshMinutes !== null && ![30, 60, 180, 360, 720].includes(refreshMinutes))) return undefined;

  if (platform === 'apple') {
    if (cadence.kind === 'custom' ? !validInterval(cadence, 365) :
        cadence.kind !== 'daily' && cadence.kind !== 'weekly') return undefined;
  } else if (platform !== 'android' || !validInterval(cadence, 2147483647)) return undefined;

  const paused = platform === 'apple' && style === 'summary' && !isEnabled;
  if (style === 'summary' && refreshMinutes !== null && (platform === 'apple' || isEnabled)) {
    const emphasis = paused ? 'paused' : platform === 'apple' && refreshMinutes !== 60 ? 'refresh-interval' : 'none';
    return refreshMinutes < 60
      ? { kind: 'refresh', unit: 'minute', count: refreshMinutes, paused, emphasis }
      : { kind: 'refresh', unit: 'hour', count: refreshMinutes / 60, paused, emphasis };
  }

  if (platform === 'android' && !isEnabled) return { kind: 'manual', paused: false, emphasis: 'none' };
  const clock = paused ? 'paused' : 'clock';
  if (platform === 'apple') {
    if (cadence.kind === 'custom') {
      return { kind: 'custom', unit: cadence.unit, count: cadence.count, paused, emphasis: clock };
    }
    if (cadence.kind === 'weekly') return { kind: 'weekly', weekday, paused, emphasis: paused ? 'paused' : 'weekday' };
  } else {
    if (cadence.count !== 1) return { kind: 'custom', unit: cadence.unit, count: cadence.count, paused, emphasis: clock };
    if (cadence.unit === 'month') return { kind: 'monthly', paused, emphasis: clock };
    if (cadence.unit === 'week') return { kind: 'weekly', weekday, paused, emphasis: clock };
  }
  const period = automationDayPeriod(hour);
  return period && { kind: 'daily', period, paused, emphasis: clock };
}
