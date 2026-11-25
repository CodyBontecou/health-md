import { automationScheduleStepAvailable } from './automation-schedule-draft.js';

const automationScheduleFrequencies = ['daily', 'weekly', 'custom'] as const;
type Frequency = typeof automationScheduleFrequencies[number];
export type AutomationScheduleControl = Frequency | 'int-' | 'int+' | 'back-' | 'back+';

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
  readonly interval?: Stepper;
  readonly lookback: Stepper;
  readonly lookbackHelp: string;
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

/** Projects controls from the visible native selection and localized labels. */
export function projectAutomationScheduleControls(input: unknown): AutomationScheduleControls | undefined {
  if (!Array.isArray(input) || input.length !== 9) return undefined;
  const [kind, direction, selection, repeatTitle, labels, intervalInput, lookbackInput, lookbackHelp, colors] = input;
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
  return {
    direction, selection, repeatTitle, lookback, lookbackHelp,
    palette: { text, border, selection: selectionColor, selectedText }, ...(interval ? { interval } : {}),
    options: [{ id: 'daily', label: daily }, { id: 'weekly', label: weekly }, { id: 'custom', label: custom }],
  };
}
