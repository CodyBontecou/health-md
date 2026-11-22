import type { JsonValue } from '../../encoding/types.js';
import { fields, integer, invalid, text } from './android-v7-body-json-preview.js';

const conditionNames = [
  'sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mobility',
  'reproductive_health', 'mindfulness', 'workouts', 'planned_workouts', 'medical_resources',
] as const;

export type V7Section = (typeof conditionNames)[number];

// Kotlin substitutes the planned and medical lists before the completed workout list.
const summaryOrder = [...conditionNames.filter(section => section !== 'workouts'), 'workouts'] as const;

const summaryTokens: Readonly<Record<V7Section, string>> = {
  sleep: 'sleep_metrics',
  activity: 'activity_metrics',
  heart: 'heart_metrics',
  vitals: 'vitals_metrics',
  body: 'body_metrics',
  nutrition: 'nutrition_metrics',
  mobility: 'mobility_metrics',
  reproductive_health: 'reproductive_health_metrics',
  mindfulness: 'mindfulness_metrics',
  workouts: 'workout_list',
  planned_workouts: 'planned_workout_list',
  medical_resources: 'medical_resources_metrics',
};

const defaultSections = [
  ['sleep', 'Sleep'], ['activity', 'Activity'], ['heart', 'Heart'], ['vitals', 'Vitals'],
  ['body', 'Body'], ['nutrition', 'Nutrition'], ['mobility', 'Mobility'], ['workouts', 'Workouts'],
] as const;

const defaultTemplate = '# Health Data — {{date}}\n\n' + defaultSections.map(([section, heading]) =>
  `{{#${section}}}\n## ${heading}\n{{${summaryTokens[section]}}}\n{{/${section}}}`).join('\n\n');

const emojis: Readonly<Partial<Record<V7Section, string>>> = {
  sleep: '😴', activity: '🏃', heart: '❤️', vitals: '🩺', body: '📏', nutrition: '🍎',
  mobility: '🚶', reproductive_health: '🌸', mindfulness: '🧘', workouts: '💪', planned_workouts: '💪',
};

const bullets = new Map([['DASH', '-'], ['ASTERISK', '*'], ['PLUS', '+']]);

export function readV7MarkdownTemplate(value: JsonValue | undefined) {
  const keys = ['style', 'customTemplate', 'sectionHeaderLevel', 'useEmoji', 'includeSummary', 'bulletStyle'];
  const settings = value === undefined ? new Map<string, JsonValue>() : fields(value, keys);
  const style = settings.has('style') ? text(settings.get('style')) : 'STANDARD';
  if (!['STANDARD', 'COMPACT', 'DETAILED', 'CUSTOM'].includes(style)) invalid();
  const bullet = bullets.get(settings.has('bulletStyle') ? text(settings.get('bulletStyle')) : 'DASH');
  if (bullet === undefined) invalid();
  const level = settings.has('sectionHeaderLevel') ? integer(settings.get('sectionHeaderLevel'), 0, 16_384) : 2;
  const custom = settings.has('customTemplate') ? text(settings.get('customTemplate')) : defaultTemplate;
  const useEmoji = settings.get('useEmoji');
  const includeSummary = settings.get('includeSummary');
  if ((useEmoji !== undefined && useEmoji.kind !== 'boolean') ||
      (includeSummary !== undefined && includeSummary.kind !== 'boolean')) invalid();

  return {
    style,
    custom,
    heading: (section: V7Section, title: string) => {
      const emoji = useEmoji?.value ? emojis[section] : undefined;
      return '#'.repeat(level) + ' ' + (emoji ? emoji + ' ' : '') + title;
    },
    bullet: (line: string) => line.startsWith('- ') ? bullet + line.slice(1) : line,
  };
}

export type V7MarkdownTemplate = ReturnType<typeof readV7MarkdownTemplate>;

export function markdownLines(lines: readonly string[]): string {
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}

function substitute(template: string, token: string, value: string, maximumBytes: number): string {
  const parts = template.split('{{' + token + '}}');
  if (parts.length === 1) return template;
  const characterCount = parts.reduce((count, part) => count + part.length, 0) + value.length * (parts.length - 1);
  if (characterCount > maximumBytes) invalid();
  // Joining treats dollar signs in captured summaries as literal text.
  return parts.join(value);
}

export function renderV7CustomMarkdown(template: string, day: string, summaries: ReadonlyMap<V7Section, string>,
  metrics: string, maximumBytes: number): string {
  for (const section of conditionNames) {
    const pattern = new RegExp('\\{\\{#' + section + '\\}\\}(.*?)\\{\\{/' + section + '\\}\\}', 'gsu');
    template = template.replace(pattern, (_match, contents: string) => summaries.has(section) ? contents : '');
  }
  template = substitute(template, 'date', day, maximumBytes);
  for (const section of summaryOrder) {
    template = substitute(template, summaryTokens[section], summaries.get(section) ?? '', maximumBytes);
  }
  return substitute(template, 'metrics', metrics, maximumBytes);
}
