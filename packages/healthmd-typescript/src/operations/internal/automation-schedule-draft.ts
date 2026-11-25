import { isAutomationTimingUnit } from './automation-timing-presentation.js';
import type { AutomationTimingUnit } from './automation-timing-presentation.js';

type Frequency = 'daily' | 'weekly' | 'custom';
type Draft = {
  readonly count: number;
  readonly unit: AutomationTimingUnit;
  readonly anchorDay: number;
  readonly lookbackDays: number;
} & ({ readonly platform: 'apple'; readonly frequency: Frequency } | { readonly platform: 'android' });
type Edit =
  | ['repeat', Frequency, number]
  | ['interval' | 'lookback', -1 | 1]
  | ['unit', AutomationTimingUnit]
  | ['start', number];

function frequencyOf(draft: Draft): Frequency {
  if (draft.platform === 'apple') return draft.frequency;
  if (draft.count === 1 && draft.unit === 'day') return 'daily';
  if (draft.count === 1 && draft.unit === 'week') return 'weekly';
  return 'custom';
}

// Android permits older persisted counts above the editor's upper limit. Its buttons
// can only move to an in-range value, so a count of 367 cannot be decremented here.
function step(value: number, delta: number, max: number): number {
  const next = value + delta;
  return next >= 1 && next <= max ? next : value;
}

function editSchedule(draft: Draft, edit: Edit): Draft | undefined {
  const frequency = frequencyOf(draft);
  if (edit[0] === 'repeat') {
    const [, selected, today] = edit;
    if (selected === frequency) return draft;
    const anchorDay = selected === 'custom' ? today : draft.anchorDay;
    if (draft.platform === 'apple') return { ...draft, frequency: selected, anchorDay };
    if (selected === 'custom') return { ...draft, count: 2, anchorDay };
    return { ...draft, count: 1, unit: selected === 'daily' ? 'day' : 'week' };
  }
  if (edit[0] === 'lookback') return { ...draft, lookbackDays: step(draft.lookbackDays, edit[1], 30) };
  if (frequency !== 'custom') return undefined;
  if (edit[0] === 'interval') return { ...draft, count: step(draft.count, edit[1], 365) };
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

function isAnchorDay(value: unknown): value is number {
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
  if (!Array.isArray(frame) || frame.length !== 5) return undefined;
  const [frequency, count, unit, anchorDay, lookbackDays] = frame;
  if (!isAutomationTimingUnit(unit) || !isAnchorDay(anchorDay) || !integerIn(lookbackDays, 1, 30)) return undefined;

  const values = { count, unit, anchorDay, lookbackDays };
  let draft: Draft;
  if (platform === 'apple' && isFrequency(frequency) && integerIn(count, 1, 365)) {
    draft = { ...values, count, platform, frequency };
  } else if (platform === 'android' && frequency === null && integerIn(count, 1, 2147483647)) {
    draft = { ...values, count, platform };
  } else {
    return undefined;
  }

  const edit = decodeEdit(command);
  const next = edit && editSchedule(draft, edit);
  if (!next) return undefined;
  return JSON.stringify([frequencyOf(next), next.count, next.unit, next.anchorDay, next.lookbackDays]);
}
