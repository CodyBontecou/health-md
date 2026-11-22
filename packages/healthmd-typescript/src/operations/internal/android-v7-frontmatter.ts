import type { JsonValue } from '../../encoding/types.js';
import { fields, invalid, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';

const settingsKeys = [
  'fields', 'customFields', 'placeholderFields', 'includeDate', 'includeType',
  'customDateKey', 'customTypeKey', 'customTypeValue', 'keyStyle',
];

function optionalText(settings: Fields, key: string, fallback: string): string {
  return settings.has(key) ? text(settings.get(key)) : fallback;
}

function enabled(settings: Fields, key: string): boolean {
  const value = settings.get(key);
  if (value === undefined) return true;
  if (value.kind !== 'boolean') invalid();
  return value.value;
}

function list(value: JsonValue | undefined): readonly JsonValue[] {
  if (value === undefined) return [];
  if (value.kind !== 'array') invalid();
  return value.items;
}

function camelCase(key: string): string {
  const [first, ...parts] = key.split('_');
  return first + parts.map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

export function readV7Frontmatter(value: JsonValue | undefined) {
  const settings: Fields = value === undefined ? new Map() : fields(value, settingsKeys);
  const style = optionalText(settings, 'keyStyle', 'SNAKE_CASE');
  if (style !== 'SNAKE_CASE' && style !== 'CAMEL_CASE') invalid();

  const includeDate = enabled(settings, 'includeDate');
  const includeType = enabled(settings, 'includeType');
  const dateKey = optionalText(settings, 'customDateKey', 'date');
  const typeKey = optionalText(settings, 'customTypeKey', 'type');
  const typeValue = optionalText(settings, 'customTypeValue', 'health-data');
  const overrides = new Map<string, string | null>();
  for (const value of list(settings.get('fields'))) {
    const field = fields(value, ['originalKey', 'customKey', 'isEnabled']);
    const original = text(field.get('originalKey'));
    const custom = optionalText(field, 'customKey', original);
    const output = enabled(field, 'isEnabled') ? custom || original : null;
    // Older configurations can omit metrics. Kotlin uses the first saved entry if one exists.
    if (!overrides.has(original)) overrides.set(original, output);
  }
  const custom = settings.get('customFields');
  const staticFields = custom === undefined ? new Map<string, JsonValue>() : fields(custom);
  const staticLines = [...staticFields.keys()].sort().map(key => key + ': ' + text(staticFields.get(key)));
  const placeholders = list(settings.get('placeholderFields')).map(text).sort().map(key => key + ': ');

  return (day: string, metrics: readonly string[], provenance: readonly string[]) => {
    const lines: string[] = [];
    if (includeDate) lines.push(dateKey + ': ' + day);
    if (includeType) lines.push(typeKey + ': ' + typeValue);
    lines.push(...staticLines, ...placeholders, ...provenance);
    for (const metric of metrics) {
      const separator = metric.indexOf(': ');
      if (separator < 0) invalid();
      const key = metric.slice(0, separator);
      const output = overrides.has(key) ? overrides.get(key) : style === 'CAMEL_CASE' ? camelCase(key) : key;
      if (output != null) lines.push(output + metric.slice(separator));
    }
    return lines;
  };
}

export type V7Frontmatter = ReturnType<typeof readV7Frontmatter>;
