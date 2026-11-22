import { parseAgentDataStoredInstant } from '../domain/agent-data-time.js';
import type { JsonValue } from '../encoding/types.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const utcSecond = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-6]\dZ$/;

export type Fields = ReadonlyMap<string, JsonValue>;
export type Check = (value: JsonValue) => boolean;
type Shape = Readonly<Record<string, Check>>;

export function fields(value: JsonValue): Fields | undefined {
  if (value.kind !== 'object') return undefined;
  const entries = new Map(value.entries.map(({ key, value }) => [key, value]));
  return entries.size === value.entries.length ? entries : undefined;
}

export function matches(entries: Fields | undefined, required: Shape, optional: Shape = {}): boolean {
  if (!entries) return false;
  for (const [key, value] of entries) {
    const check = Object.hasOwn(required, key) ? required[key] :
      Object.hasOwn(optional, key) ? optional[key] : undefined;
    if (!check?.(value)) return false;
  }
  return Object.keys(required).every(key => entries.has(key));
}

export const text: Check = value => value.kind === 'string';
export const textArray: Check = value => value.kind === 'array' && value.items.every(text);
export const identifier: Check = value => value.kind === 'string' && value.value.length === 36 && uuid.test(value.value);
export const timestamp: Check = value => value.kind === 'string' && value.value.length === 20 &&
  utcSecond.test(value.value) && parseAgentDataStoredInstant(value.value) !== undefined;
export const oneOf = (...options: string[]): Check => value => value.kind === 'string' && options.includes(value.value);
export const boolean: Check = value => value.kind === 'boolean';
export const label = (entries: Fields | undefined, key: string): string | undefined => {
  const field = entries?.get(key);
  return field?.kind === 'string' ? field.value : undefined;
};
