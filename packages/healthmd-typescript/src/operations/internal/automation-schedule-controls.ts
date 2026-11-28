import { androidScheduleFrequency, automationScheduleStepTarget } from './automation-schedule-draft.js';
import { decodeAutomationScheduleClock } from './automation-schedule-clock.js';
import { isScheduleIsoWeekday } from './automation-schedule-weekday.js';
import { isAutomationTimingUnit } from './automation-timing-presentation.js';
import {
  automationRefreshMinutes, decodeAutomationTodayPolicy, projectAutomationTodayPolicy, type TodayPolicy,
} from './automation-today-policy.js';

const automationScheduleFrequencies = ['daily', 'weekly', 'custom'] as const;
type Frequency = typeof automationScheduleFrequencies[number];
const weekdays = ['day1', 'day2', 'day3', 'day4', 'day5', 'day6', 'day7'] as const;
const units = ['u-day', 'u-week', 'u-month'] as const;
const refreshIntervals = automationRefreshMinutes.map(minutes => `r${minutes}` as const);
type ChoiceId = typeof weekdays[number] | typeof units[number] | typeof refreshIntervals[number];
type ValueControl = { readonly title: string; readonly value: string };
type DateControl = ValueControl & { readonly anchorDay: number };
type TimeControl = ValueControl & { readonly hour: number; readonly minute: number };
type Choices = ValueControl & {
  readonly selected: ChoiceId;
  readonly options: readonly { readonly id: ChoiceId; readonly label: string }[];
};
type Toggle = { readonly title: string; readonly help: string; readonly checked: boolean };
type ToggleAction = 'on' | 'off' | 'ref-on' | 'ref-off' | 'inc-on' | 'inc-off';
export type AutomationScheduleControl = Frequency | ChoiceId | ToggleAction | 'start' | 'time' | 'int-' | 'int+' | 'back-' | 'back+';

type Stepper = {
  readonly title: string;
  readonly value: string;
  readonly decrease: { readonly label: string; readonly target: number | undefined };
  readonly increase: { readonly label: string; readonly target: number | undefined };
};

export type AutomationScheduleControls = {
  readonly direction: 'ltr' | 'rtl';
  readonly selection: Frequency;
  readonly persisted: Frequency;
  readonly repeatTitle: string;
  readonly options: readonly { readonly id: Frequency; readonly label: string }[];
  readonly interval: Stepper | undefined;
  readonly weekday: Choices | undefined;
  readonly unit: Choices | undefined;
  readonly start: DateControl | undefined;
  readonly time: TimeControl;
  readonly lookback: Stepper;
  readonly lookbackHelp: string;
  readonly whenTitle: string;
  readonly todayTitle: string;
  readonly enabled: Toggle;
  readonly refresh: Toggle;
  readonly includeToday: Toggle | undefined;
  readonly refreshInterval: Choices | undefined;
  readonly todayPolicy: TodayPolicy;
  readonly palette: {
    readonly text: string;
    readonly border: string;
    readonly selection: string;
    readonly selectedText: string;
  };
};

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
}

function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-f]{8}$/i.test(value);
}

function stepper(input: unknown, count: number, limit: number): Stepper | undefined {
  if (!Array.isArray(input) || input.length !== 4) return undefined;
  const [title, value, decrease, increase] = input;
  if (!isLabel(title) || !isLabel(value) || !isLabel(decrease) || !isLabel(increase)) return undefined;
  return {
    title, value,
    decrease: { label: decrease, target: automationScheduleStepTarget(count, -1, limit) },
    increase: { label: increase, target: automationScheduleStepTarget(count, 1, limit) },
  };
}

function valueControl(input: unknown): ValueControl | undefined {
  if (!Array.isArray(input) || input.length !== 2) return undefined;
  const [title, value] = input;
  if (!isLabel(title) || !isLabel(value)) return undefined;
  return { title, value };
}

function choices(input: unknown, ids: readonly ChoiceId[], index: number): Choices | undefined {
  if (!Array.isArray(input) || input.length !== 2) return undefined;
  const [title, rows] = input;
  if (!isLabel(title) || !Array.isArray(rows) || rows.length !== ids.length) return undefined;
  const options = [];
  for (const [i, id] of ids.entries()) {
    const row: unknown = rows[i];
    if (!Array.isArray(row) || row.length !== 2 || row[0] !== id || !isLabel(row[1])) return undefined;
    options.push({ id, label: row[1] });
  }
  const current = options[index];
  if (!current) return undefined;
  return { title, value: current.label, selected: current.id, options };
}

function toggle(input: unknown): Toggle | undefined {
  if (!Array.isArray(input) || input.length !== 3) return undefined;
  const [title, help, checked] = input;
  if (!isLabel(title) || !isLabel(help) || typeof checked !== 'boolean') return undefined;
  return { title, help, checked };
}

function policyToggle(input: unknown, checked: boolean): Toggle | undefined {
  const copy = valueControl(input);
  return copy && { title: copy.title, help: copy.value, checked };
}

function dateControl(input: unknown): DateControl | undefined {
  if (!Array.isArray(input) || input.length !== 3) return undefined;
  const [title, value, anchorDay] = input;
  // Match the civil-day bounds used by the native draft comparison.
  if (!isLabel(title) || !isLabel(value) || typeof anchorDay !== 'number' ||
      !Number.isSafeInteger(anchorDay) || anchorDay < -365243219162 || anchorDay > 365241780471) return undefined;
  return { title, value, anchorDay };
}

function timeControl(input: unknown): TimeControl | undefined {
  if (!Array.isArray(input) || input.length !== 4) return undefined;
  const [title, value] = input;
  const clock = decodeAutomationScheduleClock(input.slice(2));
  if (!isLabel(title) || !isLabel(value) || !clock) return undefined;
  const [hour, minute] = clock;
  return { title, value, hour, minute };
}

function stepCommand(prefix: string, target: number | undefined): string | undefined {
  return target === undefined ? undefined : `${prefix}${target}`;
}

function toggleCommand(prefix: string, before: boolean, after: boolean): string {
  return `${prefix}${Number(before)}${Number(after)}`;
}

/** Project a command against the same draft revision that produced the visible controls. */
export function automationScheduleChoiceCommand(controls: AutomationScheduleControls, choice: AutomationScheduleControl): string | undefined {
  switch (choice) {
    case 'daily':
    case 'weekly':
    case 'custom': {
      const target = choice === 'custom' && controls.persisted !== 'custom' ? 't' : choice[0];
      return `q${controls.selection[0]}${controls.persisted[0]}${target}`;
    }
    case 'time':
      return `p${String(controls.time.hour).padStart(2, '0')}${String(controls.time.minute).padStart(2, '0')}`;
    case 'on':
    case 'off':
      return toggleCommand('s', controls.enabled.checked, choice === 'on');
    case 'start':
      return controls.start && `a${controls.start.anchorDay}`;
    case 'int-':
      return stepCommand('i-', controls.interval?.decrease.target);
    case 'int+':
      return stepCommand('i+', controls.interval?.increase.target);
    case 'back-':
      return stepCommand('b-', controls.lookback.decrease.target);
    case 'back+':
      return stepCommand('b+', controls.lookback.increase.target);
    case 'ref-on':
    case 'ref-off': {
      const next = projectAutomationTodayPolicy(controls.todayPolicy, ['refresh-enabled', choice === 'ref-on']);
      return next && toggleCommand('f', controls.todayPolicy[0], next[0]);
    }
    case 'inc-on':
    case 'inc-off': {
      const before = controls.todayPolicy[2];
      const next = projectAutomationTodayPolicy(controls.todayPolicy, ['include-today', choice === 'inc-on']);
      return before !== null && next && next[2] !== null ? toggleCommand('t', before, next[2]) : undefined;
    }
    default: {
      if (controls.weekday?.options.some(option => option.id === choice)) {
        return `w${controls.weekday.selected.slice(-1)}${choice.slice(-1)}`;
      }
      if (controls.unit?.options.some(option => option.id === choice)) {
        return `u-${controls.unit.selected.slice(2, 3)}${choice.slice(2, 3)}`;
      }
      const minutes = automationRefreshMinutes.find(value => choice === `r${value}`);
      const next = projectAutomationTodayPolicy(controls.todayPolicy, ['refresh-interval', minutes]);
      if (next) {
        const before = String(controls.todayPolicy[1]).padStart(3, '0');
        const after = String(next[1]).padStart(3, '0');
        return `r${before}${after}`;
      }
      return undefined;
    }
  }
}

/** Projects controls from the native draft data and localized labels. */
export function projectAutomationScheduleControls(input: unknown): AutomationScheduleControls | undefined {
  if (!Array.isArray(input) || input.length !== 11) return undefined;
  const [kind, direction, cadence, repeatTitle, labels, intervalInput, lookbackInput, lookbackHelp, colors, details, policy] = input;
  if (kind !== 'schedule' || (direction !== 'ltr' && direction !== 'rtl') || !Array.isArray(cadence) || cadence.length !== 6 ||
      !isLabel(repeatTitle) || !Array.isArray(labels) || labels.length !== automationScheduleFrequencies.length) return undefined;
  const [platform, selection, count, cadenceUnit, isoWeekday, lookbackDays] = cadence;
  if ((platform !== 'android' && platform !== 'apple') ||
      (selection !== 'daily' && selection !== 'weekly' && selection !== 'custom') || !isAutomationTimingUnit(cadenceUnit) ||
      typeof count !== 'number' || !Number.isSafeInteger(count) ||
      !isScheduleIsoWeekday(isoWeekday) ||
      typeof lookbackDays !== 'number' || !Number.isSafeInteger(lookbackDays)) return undefined;
  const persisted = platform === 'apple' ? selection : androidScheduleFrequency(count, cadenceUnit);
  const unitIndex = units.indexOf(`u-${cadenceUnit}`);
  const [daily, weekly, custom] = labels;
  if (!isLabel(daily) || !isLabel(weekly) || !isLabel(custom)) return undefined;
  if (!Array.isArray(colors) || colors.length !== 4) return undefined;
  const [text, border, selectionColor, selectedText] = colors;
  if (!isColor(text) || !isColor(border) || !isColor(selectionColor) || !isColor(selectedText)) return undefined;
  const interval = stepper(intervalInput, count, 365);
  const lookback = stepper(lookbackInput, lookbackDays, 30);
  if (!isLabel(lookbackHelp) || !lookback || !interval) return undefined;
  if (!Array.isArray(details) || details.length !== 4) return undefined;
  const [weekdayInput, unitInput, startInput, timeInput] = details;
  const weekday = choices(weekdayInput, weekdays, isoWeekday - 1);
  const unit = choices(unitInput, units, unitIndex);
  const start = dateControl(startInput);
  const time = timeControl(timeInput);
  if (!time || !weekday || !unit || (selection === 'custom' ? !start : startInput !== null)) return undefined;
  if (!Array.isArray(policy) || policy.length !== 7) return undefined;
  const [whenTitle, todayTitle, enabledInput, refreshInput, includeInput, intervalLabels, state] = policy;
  const todayPolicy = decodeAutomationTodayPolicy(state);
  if (!todayPolicy || (platform === 'android') !== (todayPolicy[2] === null) ||
      !Array.isArray(intervalLabels) || intervalLabels.length !== 2) return undefined;
  const [refreshEnabled, minutes, includesToday] = todayPolicy;
  const intervalOptions = choices(intervalLabels, refreshIntervals, automationRefreshMinutes.indexOf(minutes));
  const enabled = toggle(enabledInput);
  const refresh = policyToggle(refreshInput, refreshEnabled);
  const includeToday = includesToday === null ? undefined : policyToggle(includeInput, includesToday);
  if (!isLabel(whenTitle) || !isLabel(todayTitle) || !enabled || !refresh || !intervalOptions ||
      (includesToday === null ? includeInput !== null : !includeToday)) return undefined;
  const refreshInterval = refreshEnabled ? intervalOptions : undefined;
  return {
    direction, selection, persisted, repeatTitle, lookback, lookbackHelp,
    palette: { text, border, selection: selectionColor, selectedText },
    interval: selection === 'custom' ? interval : undefined,
    weekday: selection === 'weekly' ? weekday : undefined,
    unit: selection === 'custom' ? unit : undefined,
    start, time,
    whenTitle, todayTitle, enabled, refresh, includeToday, refreshInterval, todayPolicy,
    options: [{ id: 'daily', label: daily }, { id: 'weekly', label: weekly }, { id: 'custom', label: custom }],
  };
}
