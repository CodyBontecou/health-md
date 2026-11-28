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

export function projectAutomationOutputFrame(frame: unknown) {
  if (!Array.isArray(frame) || frame.length !== 8) return undefined;
  const [operation, selectedMetrics, availableMetrics, rows, dailyNoteEnabled, metrics, noteUpdate, noteLeave] = frame;
  const style = operation === 'summary-output' ? 'summary' : operation === 'output' ? 'composer' : undefined;
  if (!style || typeof selectedMetrics !== 'number' || typeof availableMetrics !== 'number'
      || typeof dailyNoteEnabled !== 'boolean' || typeof metrics !== 'string' || typeof noteUpdate !== 'string'
      || typeof noteLeave !== 'string' || !Array.isArray(rows) || rows.length > formatOrder.length) return undefined;

  const formats: AutomationOutputFormat[] = [];
  const labels: Partial<Record<AutomationOutputFormat, string>> = {};
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2) return undefined;
    const [format, label] = row;
    if (!isAutomationOutputFormat(format) || typeof label !== 'string' || formats.includes(format)) return undefined;
    formats.push(format);
    labels[format] = label;
  }
  return projectAutomationOutputChoices({ mode: 'formatted', style, selectedMetrics, availableMetrics,
    formats, dailyNoteEnabled, labels: { metrics, formats: labels, noteUpdate, noteLeave } });
}

export function verifyAutomationOutputValues(
  frame: unknown, nativeValues: Partial<Record<AutomationSentenceToken, string>>,
  style: AutomationOutputInput['style'],
): Partial<Record<AutomationSentenceToken, string>> | undefined {
  if (!Array.isArray(frame) || frame[0] !== (style === 'summary' ? 'summary-output' : 'output')) return undefined;
  const projected = projectAutomationOutputFrame(frame);
  if (!projected) return undefined;
  const values = { ...nativeValues };
  for (const token of ['metrics', 'formats', 'note'] as const) {
    if (values[token] !== projected[token]) return undefined;
    delete values[token];
  }
  return { ...values, ...projected };
}
