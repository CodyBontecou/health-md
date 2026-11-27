import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';

/** Serialize the ordered presentation tree captured by Kotlin, preserving decimal spelling. */
export function renderKotlinOrderedJson(value: JsonValue | undefined, invalid: () => never): string {
  function text(value: JsonValue | undefined): string {
    if (value?.kind !== 'string') return invalid();
    return value.value;
  }
  function array(value: JsonValue | undefined): readonly JsonValue[] {
    if (value?.kind !== 'array') return invalid();
    return value.items;
  }
  function object(value: JsonValue | undefined): ReadonlyMap<string, JsonValue> {
    if (value?.kind !== 'object') return invalid();
    const fields = new Map(value.entries.map(({ key, value }) => [key, value]));
    if (fields.size !== value.entries.length) return invalid();
    return fields;
  }
  function render(value: JsonValue | undefined, indent: number): string {
    if (indent > 64) return invalid();
    const fields = object(value);
    const type = text(fields.get('value_type'));
    if (fields.size !== (type === 'null' ? 1 : 2)) return invalid();
    const prefix = '    '.repeat(indent + 1);
    const suffix = '\n' + '    '.repeat(indent);
    switch (type) {
      case 'null': return 'null';
      case 'string': return JSON.stringify(text(fields.get('value')));
      case 'boolean': {
        const payload = fields.get('value');
        if (payload?.kind !== 'boolean') return invalid();
        return payload.value ? 'true' : 'false';
      }
      case 'number': {
        const decimal = text(fields.get('decimal'));
        if (decimal.length > 64 || exactScalars.parseSerdeNumber(decimal) === undefined) return invalid();
        return decimal;
      }
      case 'array': {
        const items = array(fields.get('items'));
        return items.length === 0 ? '[]'
          : '[\n' + items.map(item => prefix + render(item, indent + 1)).join(',\n') + suffix + ']';
      }
      case 'object': {
        const keys = new Set<string>();
        const entries = array(fields.get('entries')).map(entry => {
          const pair = object(entry);
          const key = text(pair.get('key'));
          if (pair.size !== 2 || keys.has(key)) return invalid();
          keys.add(key);
          return prefix + JSON.stringify(key) + ': ' + render(pair.get('value'), indent + 1);
        });
        return entries.length === 0 ? '{}' : '{\n' + entries.join(',\n') + suffix + '}';
      }
      default: return invalid();
    }
  }
  return render(value, 0);
}
