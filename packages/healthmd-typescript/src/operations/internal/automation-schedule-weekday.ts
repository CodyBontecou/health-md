export function isScheduleIsoWeekday(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7;
}

/** Project a weekday change in the visible Weekly mode, using native ISO weekdays. */
export function projectScheduleWeekdayEdit(frame: unknown, selection: unknown): ['weekly', number] | undefined {
  if (!Array.isArray(frame) || frame.length !== 2 || frame[0] !== 'weekly' ||
      !isScheduleIsoWeekday(frame[1]) || !isScheduleIsoWeekday(selection)) return undefined;
  return ['weekly', selection];
}
