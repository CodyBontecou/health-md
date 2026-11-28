import { projectAutomationRange, type AutomationRangeSchedule } from './automation-range-presentation.js';
import { isAutomationTimingUnit, projectAutomationTiming, type AutomationTimingSchedule } from './automation-timing-presentation.js';

export function projectAutomationRangeFrame(decoded: readonly unknown[]) {
  if (decoded.length !== 5 || (decoded[0] !== 'range' && decoded[0] !== 'summary-range')) return undefined;
  const [, platform, lookbackDays, todayRefreshEnabled, platformOption] = decoded;
  if ((platform !== 'apple' && platform !== 'android') ||
      typeof todayRefreshEnabled !== 'boolean' || typeof platformOption !== 'boolean') return undefined;
  if (lookbackDays === null && (todayRefreshEnabled || platformOption)) return undefined;
  if (lookbackDays !== null && (typeof lookbackDays !== 'number' || !Number.isSafeInteger(lookbackDays))) return undefined;
  const schedule: AutomationRangeSchedule | null = lookbackDays === null ? null : platform === 'apple'
    ? { platform, lookbackDays, todayRefreshEnabled, includeToday: platformOption }
    : { platform, lookbackDays, todayRefreshEnabled, isEnabled: platformOption };
  const result = projectAutomationRange(decoded[0] === 'summary-range' ? 'summary' : 'composer', schedule);
  if (!result) return undefined;
  return [result.kind, result.dayCount] as const;
}

export function projectAutomationTimingFrame(decoded: readonly unknown[]) {
  if (decoded.length !== 4 || decoded[0] !== 'timing') return undefined;
  const [, style, platform, frame] = decoded;
  if ((style !== 'summary' && style !== 'composer') || (platform !== 'apple' && platform !== 'android')) return undefined;
  let schedule: AutomationTimingSchedule | null = null;
  if (frame !== null) {
    if (!Array.isArray(frame) || frame.length !== 7) return undefined;
    const [hour, weekday, isEnabled, refreshMinutes, kind, unit, count] = frame;
    if (typeof hour !== 'number' || typeof weekday !== 'number' || typeof isEnabled !== 'boolean' ||
        (refreshMinutes !== null && typeof refreshMinutes !== 'number')) return undefined;
    const settings = { hour, weekday, isEnabled, refreshMinutes };
    if (platform === 'apple' && (kind === 'daily' || kind === 'weekly')) {
      if (unit !== null || count !== null) return undefined;
      schedule = { ...settings, platform, cadence: { kind } };
    } else {
      if (!isAutomationTimingUnit(unit) || typeof count !== 'number') return undefined;
      if (platform === 'apple' && kind === 'custom') schedule = { ...settings, platform, cadence: { kind, unit, count } };
      else if (platform === 'android' && kind === null) schedule = { ...settings, platform, cadence: { unit, count } };
      else return undefined;
    }
  }
  const result = projectAutomationTiming(style, schedule);
  if (!result) return undefined;
  const detail = 'period' in result ? result.period : 'weekday' in result ? result.weekday :
    'unit' in result ? result.unit : null;
  return [result.kind, result.paused, result.emphasis, detail, 'count' in result ? result.count : null] as const;
}

/** Compares both scheduling choices before the native sentence can be mounted. */
export function matchesAutomationSentenceSchedule(frame: unknown, style: 'summary' | 'composer'): boolean {
  if (!Array.isArray(frame) || frame.length !== 4) return false;
  const [range, nativeRange, timing, nativeTiming] = frame;
  if (!Array.isArray(range) || range[0] !== (style === 'summary' ? 'summary-range' : 'range') ||
      !Array.isArray(timing) || timing[1] !== style || range[1] !== timing[2] ||
      !Array.isArray(nativeRange) || !Array.isArray(nativeTiming)) return false;
  const projectedRange = projectAutomationRangeFrame(range);
  const projectedTiming = projectAutomationTimingFrame(timing);
  return projectedRange !== undefined && projectedRange.length === nativeRange.length &&
    projectedRange.every((value, index) => value === nativeRange[index]) &&
    projectedTiming !== undefined && projectedTiming.length === nativeTiming.length &&
    projectedTiming.every((value, index) => value === nativeTiming[index]);
}
