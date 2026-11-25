import type { AutomationSentenceToken } from './automation-sentence.js';

const formatOrder = ['markdown', 'obsidian_bases', 'json', 'csv'] as const;
export type AutomationOutputFormat = typeof formatOrder[number];
export function isAutomationOutputFormat(value: unknown): value is AutomationOutputFormat {
  return formatOrder.some(format => format === value);
}
type OutputToken = Extract<AutomationSentenceToken, 'metrics' | 'formats' | 'note'>;

interface AutomationOutputInput {
  readonly mode: 'formatted' | 'raw';
  readonly style: 'summary' | 'composer';
  readonly selectedMetrics: number;
  readonly availableMetrics: number;
  readonly formats: readonly AutomationOutputFormat[];
  readonly dailyNoteEnabled: boolean;
  readonly labels: {
    readonly metrics: string;
    readonly formats: Readonly<Partial<Record<AutomationOutputFormat, string>>>;
    readonly noteUpdate: string;
    readonly noteLeave: string;
  };
}

/** Resolves output choices that use the same rules in both native automation views. */
export function projectAutomationOutputChoices(
  input: AutomationOutputInput,
): Readonly<Partial<Record<OutputToken, string>>> | undefined {
  const { mode, style, selectedMetrics, availableMetrics, dailyNoteEnabled, labels } = input;
  if (mode !== 'formatted' || (style !== 'summary' && style !== 'composer') ||
      !Number.isSafeInteger(selectedMetrics) || selectedMetrics < 0 ||
      !Number.isSafeInteger(availableMetrics) || availableMetrics < 0) return undefined;

  const selected = new Set(input.formats);
  const formats = formatOrder.filter(format => selected.has(format));
  if (formats.length !== selected.size) return undefined;

  const composer = style === 'composer';
  const notesOnly = selected.has('markdown') && !selected.has('json') && !selected.has('csv');
  const choices: Partial<Record<OutputToken, string>> = {};
  if (composer || selectedMetrics < availableMetrics) choices.metrics = labels.metrics;
  if (composer || !notesOnly) {
    const names = formats.map(format => labels.formats[format]);
    if (names.some(name => name === undefined)) return undefined;
    const joined = names.join(' + ');
    // The native composers display different placeholders when format copy is empty.
    if (composer && joined === '') return undefined;
    if (joined !== '') choices.formats = joined;
  }
  if (dailyNoteEnabled) choices.note = labels.noteUpdate;
  else if (composer) choices.note = labels.noteLeave;
  return choices;
}
