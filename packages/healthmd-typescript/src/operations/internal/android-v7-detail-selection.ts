import type { JsonValue } from '../../encoding/types.js';
import { fields, invalid, text } from './android-v7-body-json-preview.js';

const groups = [
  'activity', 'body', 'nutrition', 'heart', 'vitals', 'sleep', 'mobility', 'reproductive_health', 'mindfulness', 'workouts',
] as const;
type Group = typeof groups[number];
export type SleepDetail = 'summary' | 'sessions' | 'detailed';
export type V7Detail = Readonly<{
  detailed: (group: Group) => boolean;
  sleep: SleepDetail;
}>;

export const defaultExpansionDetail: V7Detail = {
  detailed: group => group === 'activity' || group === 'body' || group === 'nutrition',
  sleep: 'summary',
};

export function readV7Detail(value: JsonValue | undefined): V7Detail {
  const overrides = fields(value, groups);
  const detailed = new Set<string>();
  let sleep: SleepDetail = 'summary';
  for (const [group, raw] of overrides) {
    const choice = text(raw);
    if (choice !== 'summary' && choice !== 'detailed' && (group !== 'sleep' || choice !== 'sessions')) invalid();
    if (choice === 'detailed') detailed.add(group);
    if (group === 'sleep') sleep = choice;
  }
  if (!['activity', 'body', 'nutrition'].some(group => detailed.has(group))) invalid();
  return { detailed: group => detailed.has(group), sleep };
}
