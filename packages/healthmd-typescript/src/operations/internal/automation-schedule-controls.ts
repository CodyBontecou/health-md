import { automationScheduleStepAvailable } from './automation-schedule-draft.js';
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
  readonly decrease: { readonly label: string; readonly enabled: boolean };
  readonly increase: { readonly label: string; readonly enabled: boolean };
};

export type AutomationScheduleControls = {
  readonly direction: 'ltr' | 'rtl';
  readonly selection: Frequency;
  readonly repeatTitle: string;
  readonly options: readonly { readonly id: Frequency; readonly label: string }[];
  readonly interval: Stepper | undefined;
  readonly weekday: Choices | undefined;
  readonly unit: Choices | undefined;
  readonly start: ValueControl | undefined;
  readonly time: ValueControl;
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

function stepper(input: unknown, limit: number): Stepper | undefined {
  if (!Array.isArray(input) || input.length !== 5) return undefined;
  const [count, title, value, decrease, increase] = input;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || !isLabel(title) || !isLabel(value) ||
      !isLabel(decrease) || !isLabel(increase)) return undefined;
  return {
    title, value,
    decrease: { label: decrease, enabled: automationScheduleStepAvailable(count, -1, limit) },
    increase: { label: increase, enabled: automationScheduleStepAvailable(count, 1, limit) },
  };
}

function valueControl(input: unknown): ValueControl | undefined {
  if (!Array.isArray(input) || input.length !== 2) return undefined;
  const [title, value] = input;
  if (!isLabel(title) || !isLabel(value)) return undefined;
  return { title, value };
}

function choices(input: unknown, ids: readonly ChoiceId[]): Choices | undefined {
  if (!Array.isArray(input) || input.length !== 3) return undefined;
  const [title, index, labels] = input;
  if (!isLabel(title) || !Number.isInteger(index) || !Array.isArray(labels) ||
      labels.length !== ids.length) return undefined;
  const options = [];
  for (const [i, id] of ids.entries()) {
    const label: unknown = labels[i];
    if (!isLabel(label)) return undefined;
    options.push({ id, label });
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

/** Check a Today edit against the same draft revision that produced the visible controls. */
export function permitsAutomationScheduleChoice(controls: AutomationScheduleControls, choice: AutomationScheduleControl): boolean {
  switch (choice) {
    case 'ref-on':
    case 'ref-off':
      return projectAutomationTodayPolicy(controls.todayPolicy, ['refresh-enabled', choice === 'ref-on']) !== undefined;
    case 'inc-on':
    case 'inc-off':
      return projectAutomationTodayPolicy(controls.todayPolicy, ['include-today', choice === 'inc-on']) !== undefined;
    default: {
      if (!choice.startsWith('r')) return true;
      const minutes = automationRefreshMinutes.find(value => choice === `r${value}`);
      return minutes !== undefined &&
        projectAutomationTodayPolicy(controls.todayPolicy, ['refresh-interval', minutes]) !== undefined;
    }
  }
}

/** Projects controls from the visible native selection and localized labels. */
export function projectAutomationScheduleControls(input: unknown): AutomationScheduleControls | undefined {
  if (!Array.isArray(input) || input.length !== 11) return undefined;
  const [kind, direction, selection, repeatTitle, labels, intervalInput, lookbackInput, lookbackHelp, colors, details, policy] = input;
  if (kind !== 'schedule' || (direction !== 'ltr' && direction !== 'rtl') ||
      (selection !== 'daily' && selection !== 'weekly' && selection !== 'custom') ||
      !isLabel(repeatTitle) || !Array.isArray(labels) || labels.length !== automationScheduleFrequencies.length) return undefined;
  const [daily, weekly, custom] = labels;
  if (!isLabel(daily) || !isLabel(weekly) || !isLabel(custom)) return undefined;
  if (!Array.isArray(colors) || colors.length !== 4) return undefined;
  const [text, border, selectionColor, selectedText] = colors;
  if (!isColor(text) || !isColor(border) || !isColor(selectionColor) || !isColor(selectedText)) return undefined;
  const interval = selection === 'custom' ? stepper(intervalInput, 365) : undefined;
  const lookback = stepper(lookbackInput, 30);
  if (!isLabel(lookbackHelp) || !lookback || (selection === 'custom' ? !interval : intervalInput !== null)) return undefined;
  if (!Array.isArray(details) || details.length !== 4) return undefined;
  const [weekdayInput, unitInput, startInput, timeInput] = details;
  const weekday = choices(weekdayInput, weekdays);
  const unit = choices(unitInput, units);
  const start = valueControl(startInput);
  const time = valueControl(timeInput);
  if (!time || (selection === 'weekly' ? !weekday : weekdayInput !== null) ||
      (selection === 'custom' ? !unit || !start : unitInput !== null || startInput !== null)) return undefined;
  if (!Array.isArray(policy) || policy.length !== 7) return undefined;
  const [whenTitle, todayTitle, enabledInput, refreshInput, includeInput, intervalLabels, state] = policy;
  const todayPolicy = decodeAutomationTodayPolicy(state);
  if (!todayPolicy || !Array.isArray(intervalLabels) || intervalLabels.length !== 2) return undefined;
  const [refreshEnabled, minutes, includesToday] = todayPolicy;
  const [intervalTitle, labeledIntervals] = intervalLabels;
  if (!Array.isArray(labeledIntervals) || labeledIntervals.length !== automationRefreshMinutes.length ||
      !labeledIntervals.every((row, index) =>
        Array.isArray(row) && row.length === 2 && row[0] === automationRefreshMinutes[index])) return undefined;
  const intervalOptions = choices([
    intervalTitle, automationRefreshMinutes.indexOf(minutes), labeledIntervals.map(row => row[1]),
  ], refreshIntervals);
  const enabled = toggle(enabledInput);
  const refresh = policyToggle(refreshInput, refreshEnabled);
  const includeToday = includesToday === null ? undefined : policyToggle(includeInput, includesToday);
  if (!isLabel(whenTitle) || !isLabel(todayTitle) || !enabled || !refresh || !intervalOptions ||
      (includesToday === null ? includeInput !== null : !includeToday)) return undefined;
  const refreshInterval = refreshEnabled ? intervalOptions : undefined;
  return {
    direction, selection, repeatTitle, lookback, lookbackHelp,
    palette: { text, border, selection: selectionColor, selectedText },
    interval, weekday, unit, start, time,
    whenTitle, todayTitle, enabled, refresh, includeToday, refreshInterval, todayPolicy,
    options: [{ id: 'daily', label: daily }, { id: 'weekly', label: weekly }, { id: 'custom', label: custom }],
  };
}
