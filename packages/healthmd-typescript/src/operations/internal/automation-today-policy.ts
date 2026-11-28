export const automationRefreshMinutes = [30, 60, 180, 360, 720] as const;
type RefreshMinutes = typeof automationRefreshMinutes[number];
type TodayPolicy = readonly [refreshEnabled: boolean, minutes: RefreshMinutes, includeToday: boolean | null];

function isRefreshMinutes(value: unknown): value is RefreshMinutes {
  return automationRefreshMinutes.some(minutes => minutes === value);
}

/** Projects the draft fields only. A null include-today field represents an unsupported control. */
export function projectAutomationTodayPolicy(state: unknown, action: unknown): TodayPolicy | undefined {
  if (!Array.isArray(state) || state.length !== 3 || !Array.isArray(action) || action.length !== 2) return undefined;
  const [refreshEnabled, minutes, includeToday] = state;
  if (typeof refreshEnabled !== 'boolean' || !isRefreshMinutes(minutes) ||
      (includeToday !== null && typeof includeToday !== 'boolean')) return undefined;
  const [kind, value] = action;
  switch (kind) {
    case 'refresh-enabled':
      return typeof value === 'boolean' ? [value, minutes, includeToday] : undefined;
    case 'refresh-interval':
      return refreshEnabled && isRefreshMinutes(value) ? [true, value, includeToday] : undefined;
    case 'include-today':
      return typeof includeToday === 'boolean' && typeof value === 'boolean' ? [refreshEnabled, minutes, value] : undefined;
    default:
      return undefined;
  }
}
