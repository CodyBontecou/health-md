const refreshIntervals = [30, 60, 180, 360, 720] as const;

export interface AutomationRefreshSchedule {
  readonly enabled: boolean;
  readonly refreshEnabled: boolean;
  readonly preferredMinuteOfDay: number;
  readonly intervalMinutes: number;
  readonly enabledAtMillis: number | null;
  readonly lastSuccessMillis: number | null;
}

export interface AutomationRefreshCalendar {
  /** The native calendar resolves gaps, folds and local day boundaries. */
  resolve(day: 'today' | 'tomorrow', minuteOfDay: number): number | null;
}

export interface AutomationRefreshOccurrence {
  readonly nextMillis: number | null;
  readonly dueMillis: number | null;
}

export function isAutomationRefreshTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Math.abs(value) <= 8_640_000_000_000_000;
}

/** Compare Today Refresh slots without dispatching work or updating a native frontier. */
export function evaluateAutomationRefresh(
  schedule: AutomationRefreshSchedule,
  nowMillis: number,
  calendar: AutomationRefreshCalendar,
): AutomationRefreshOccurrence | undefined {
  const { enabled, refreshEnabled, preferredMinuteOfDay, intervalMinutes, enabledAtMillis, lastSuccessMillis } = schedule;
  if (typeof enabled !== 'boolean' || typeof refreshEnabled !== 'boolean' || !isAutomationRefreshTimestamp(nowMillis) ||
      (enabledAtMillis !== null && !isAutomationRefreshTimestamp(enabledAtMillis)) ||
      (lastSuccessMillis !== null && !isAutomationRefreshTimestamp(lastSuccessMillis)) ||
      !Number.isInteger(preferredMinuteOfDay) || preferredMinuteOfDay < 0 || preferredMinuteOfDay >= 1440 ||
      !refreshIntervals.some(interval => interval === intervalMinutes)) return undefined;
  if (!enabled || !refreshEnabled) return { nextMillis: null, dueMillis: null };

  let nextMillis = null;
  let dueMillis = null;
  const frontier = Math.max(enabledAtMillis ?? -Infinity, lastSuccessMillis ?? -Infinity);
  // Gap resolution can return the same instant for multiple wall-clock slots
  // or produce them out of order. Choose the extrema by instant.
  for (let minute = preferredMinuteOfDay; minute < 1440; minute += intervalMinutes) {
    const slot = calendar.resolve('today', minute);
    if (slot === null) continue;
    if (!isAutomationRefreshTimestamp(slot)) return undefined;
    if (slot > nowMillis) nextMillis = Math.min(nextMillis ?? slot, slot);
    else if (slot > frontier) dueMillis = Math.max(dueMillis ?? slot, slot);
  }
  if (nextMillis === null) {
    nextMillis = calendar.resolve('tomorrow', preferredMinuteOfDay);
    if (nextMillis !== null && (!isAutomationRefreshTimestamp(nextMillis) || nextMillis <= nowMillis)) return undefined;
  }
  return { nextMillis, dueMillis };
}
