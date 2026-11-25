export type AutomationRangeSchedule = {
  readonly lookbackDays: number;
  readonly todayRefreshEnabled: boolean;
} & (
  | { readonly platform: 'apple'; readonly includeToday: boolean }
  | { readonly platform: 'android'; readonly isEnabled: boolean }
);

export type AutomationRangePresentation =
  | { readonly kind: 'today' | 'yesterday'; readonly dayCount: 1 }
  | { readonly kind: 'rolling'; readonly dayCount: number };

/** Projects the range label and template choice. The native host supplies localized copy. */
export function projectAutomationRange(
  style: 'composer' | 'summary',
  schedule: AutomationRangeSchedule | null,
): AutomationRangePresentation | undefined {
  if (style !== 'composer' && style !== 'summary') return undefined;
  if (schedule === null) return { kind: 'yesterday', dayCount: 1 };
  if (!Number.isSafeInteger(schedule.lookbackDays) || typeof schedule.todayRefreshEnabled !== 'boolean' ||
      (schedule.platform === 'apple' ? typeof schedule.includeToday !== 'boolean' :
        schedule.platform !== 'android' || typeof schedule.isEnabled !== 'boolean')) return undefined;

  // A paused Apple summary retains the Today Refresh range. Android's uses the saved lookback.
  const today = style === 'summary' && schedule.todayRefreshEnabled &&
    (schedule.platform === 'apple' || schedule.isEnabled);
  if (today) return { kind: 'today', dayCount: 1 };

  const days = schedule.lookbackDays + (schedule.platform === 'apple' && schedule.includeToday ? 1 : 0);
  if (!Number.isSafeInteger(days)) return undefined;
  return days > 1 ? { kind: 'rolling', dayCount: days } : { kind: 'yesterday', dayCount: 1 };
}
