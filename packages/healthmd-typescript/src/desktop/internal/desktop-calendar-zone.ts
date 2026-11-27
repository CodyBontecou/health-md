import { isChronoCalendarSecond } from '../../encoding/chrono-calendar-range.js';
import { calendarZoneTableIds } from '../../generated/calendar-zone-table-ids.js';
import { calendarOffsetTables } from '../../generated/desktop-calendar-zones.js';

const zoneTables = new Map(calendarZoneTableIds);

export function desktopCalendarDateAtSecond(second: bigint, timeZoneId: string): string | undefined {
  const id = zoneTables.get(timeZoneId);
  if (id === undefined || !isChronoCalendarSecond(second)) return undefined;
  const table = calendarOffsetTables[id]!;
  const epoch = Number(second);

  // The first offset precedes all transitions. Each subsequent pair takes
  // effect at its timestamp and remains active up to the next transition.
  let first = 0;
  let last = (table.length - 1) / 2;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (table[2 * middle + 1]! <= epoch) first = middle + 1;
    else last = middle;
  }

  const date = new Date((epoch + table[2 * first]!) * 1000);
  const year = date.getUTCFullYear();
  if (year < -262143 || year > 262142) return undefined;
  const sign = year < 0 ? '-' : year > 9999 ? '+' : '';
  const yearText = sign + String(Math.abs(year)).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${yearText}-${month}-${day}`;
}
