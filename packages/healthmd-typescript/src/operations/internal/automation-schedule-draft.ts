import { isAutomationTimingUnit } from './automation-timing-presentation.js';
import type { AutomationTimingUnit } from './automation-timing-presentation.js';

type Frequency = 'daily' | 'weekly' | 'custom';
type Draft = {
  readonly count: number;
  readonly unit: AutomationTimingUnit;
  readonly anchorDay: number;
  readonly lookbackDays: number;
} & ({ readonly platform: 'apple'; readonly frequency: Frequency } | { readonly platform: 'android'; readonly selection?: Frequency });
type Edit =
  | ['repeat', Frequency, number]
  | ['interval' | 'lookback', -1 | 1]
  | ['unit', AutomationTimingUnit]
  | ['start', number];

function frequencyOf(draft: Draft): Frequency {
  if (draft.platform === 'apple') return draft.frequency;
  return androidScheduleFrequency(draft.count, draft.unit);
}

export function androidScheduleFrequency(count: number, unit: AutomationTimingUnit): Frequency {
  if (count === 1 && unit === 'day') return 'daily';
  if (count === 1 && unit === 'week') return 'weekly';
  return 'custom';
}

export function projectAutomationCustomRepeat(platform: Draft['platform'], persisted: Frequency) {
  if (persisted === 'custom') return { command: 'c-keep' } as const;
  return platform === 'android' ? { command: 'c2today', count: 2 } as const : { command: 'ctoday' } as const;
}

export function automationScheduleStepTarget(value: number, delta: -1 | 1, max: number): number | undefined {
  const next = value + delta;
  return next >= 1 && next <= max ? next : undefined;
}

// Android permits older persisted counts above the editor's upper limit. Its buttons
// can only move to an in-range value, so a count of 367 cannot be decremented here.
function step(platform: Draft['platform'], value: number, delta: -1 | 1, max: number): number {
  const next = value + delta;
  if (platform === 'apple') return Math.min(Math.max(1, next), max);
  return automationScheduleStepTarget(value, delta, max) ?? value;
}

function editSchedule(draft: Draft, edit: Edit): Draft | undefined {
  const frequency = frequencyOf(draft);
  if (edit[0] === 'repeat') {
    const [, selected, today] = edit;
    const custom = selected === 'custom' ? projectAutomationCustomRepeat(draft.platform, frequency) : undefined;
    const anchorDay = custom && custom.command !== 'c-keep' ? today : draft.anchorDay;
    if (draft.platform === 'apple') return { ...draft, frequency: selected, anchorDay };
    // Android stores the segment selection separately from its persisted cadence.
    const next = draft.selection === undefined ? draft : { ...draft, selection: selected };
    if (custom) return custom.command === 'c2today' ? { ...next, count: custom.count, anchorDay } : next;
    return { ...next, count: 1, unit: selected === 'daily' ? 'day' : 'week' };
  }
  if (edit[0] === 'lookback') return { ...draft, lookbackDays: step(draft.platform, draft.lookbackDays, edit[1], 30) };
  if ((draft.platform === 'android' ? draft.selection ?? frequency : frequency) !== 'custom') return undefined;
  if (edit[0] === 'interval') return { ...draft, count: step(draft.platform, draft.count, edit[1], 365) };
  if (edit[0] === 'unit') return { ...draft, unit: edit[1] };
  if (edit[0] === 'start') return { ...draft, anchorDay: edit[1] };
  return undefined;
}

function isFrequency(value: unknown): value is Frequency {
  return value === 'daily' || value === 'weekly' || value === 'custom';
}

function integerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isAnchorDay(value: unknown): value is number {
  return integerIn(value, -365243219162, 365241780471); // java.time.LocalDate epoch day range
}

function decodeEdit(value: unknown): Edit | undefined {
  if (!Array.isArray(value)) return undefined;
  const [kind, selection, today] = value;
  if (kind === 'repeat' && value.length === 3 && isFrequency(selection) && isAnchorDay(today)) {
    return [kind, selection, today];
  }
  if (value.length !== 2) return undefined;
  if ((kind === 'interval' || kind === 'lookback') && (selection === -1 || selection === 1)) return [kind, selection];
  if (kind === 'unit' && isAutomationTimingUnit(selection)) return [kind, selection];
  if (kind === 'start' && isAnchorDay(selection)) return [kind, selection];
  return undefined;
}

/** Stage a cadence, anchor, or lookback edit using native calendar days. Saving stays with the caller. */
export function compareAutomationScheduleDraft(request: readonly unknown[]): string | undefined {
  if (request.length !== 4) return undefined;
  const [, platform, frame, command] = request;
  if (!Array.isArray(frame) || (frame.length !== 5 && frame.length !== 6)) return undefined;
  const [frequency, count, unit, anchorDay, lookbackDays, selection] = frame;
  if (!isAutomationTimingUnit(unit) || !isAnchorDay(anchorDay)) return undefined;

  let draft: Draft;
  if (platform === 'apple' && frame.length === 5 && isFrequency(frequency) &&
      integerIn(count, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) &&
      integerIn(lookbackDays, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)) {
    draft = { count, unit, anchorDay, lookbackDays, platform, frequency };
  } else if (platform === 'android' && frequency === null && integerIn(count, 1, 2147483647) &&
      integerIn(lookbackDays, 1, 30) && (frame.length === 5 || isFrequency(selection))) {
    draft = { count, unit, anchorDay, lookbackDays, platform, ...(isFrequency(selection) ? { selection } : {}) };
  } else {
    return undefined;
  }

  const edit = decodeEdit(command);
  const next = edit && editSchedule(draft, edit);
  if (!next) return undefined;
  const result = [frequencyOf(next), next.count, next.unit, next.anchorDay, next.lookbackDays];
  if (next.platform === 'android' && next.selection !== undefined) result.push(next.selection);
  return JSON.stringify(result);
}
