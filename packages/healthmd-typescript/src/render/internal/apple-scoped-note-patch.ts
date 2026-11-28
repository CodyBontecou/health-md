import { scalarAt } from '../../encoding/utf8.js';

interface NativeProperty {
  readonly key: string;
  readonly text: string;
}

interface AppleScopedNotePatchInput {
  readonly profile: 'apple-v8' | 'apple-v11';
  /** Exact record text after native capture admission, including original numeric lexemes. */
  readonly recordJson: string;
  /** Native YAML string-key properties and their physical blocks, in source order. */
  readonly properties: readonly NativeProperty[];
  readonly selectedProperties: readonly string[];
  readonly markdownBody: string;
  readonly injectSections: boolean;
}

const maximumBytes = 8 * 1024 * 1024;
const kindKey = 'healthmd_injection_kind';
const captureKey = 'healthmd_daily_injection_v1';
const nightCaptureKey = 'healthmd_daily_injection_v2';
const reserved = new Set([kindKey, captureKey, nightCaptureKey]);

function requireText(value: string, limit: number): number {
  if (typeof value !== 'string') throw Error('invalid_scoped_note_patch');
  if (value.length > limit) throw Error('scoped_note_patch_too_large');
  let bytes = 0;
  for (let offset = 0; offset < value.length;) {
    const character = scalarAt(value, offset);
    if (character === undefined || character.scalar === 0) throw Error('invalid_scoped_note_patch');
    const { scalar, next } = character;
    bytes += scalar < 0x80 ? 1 : scalar < 0x800 ? 2 : scalar <= 0xffff ? 3 : 4;
    if (bytes > limit) throw Error('scoped_note_patch_too_large');
    offset = next;
  }
  return bytes;
}

/** Projects a personal-note patch from one native-admitted Apple capture. */
export function prepareAppleScopedNotePatch(input: AppleScopedNotePatchInput): string {
  const { profile, recordJson, properties, selectedProperties, markdownBody, injectSections } = input;
  if ((profile !== 'apple-v8' && profile !== 'apple-v11') || typeof injectSections !== 'boolean'
    || !Array.isArray(properties) || !Array.isArray(selectedProperties) || selectedProperties.length > 512) {
    throw Error('invalid_scoped_note_patch');
  }
  requireText(recordJson, maximumBytes);
  requireText(markdownBody, maximumBytes);
  const names = new Set<string>();
  for (const key of selectedProperties) {
    if (requireText(key, 128) === 0 || reserved.has(key) || names.has(key)) throw Error('invalid_scoped_note_patch');
    names.add(key);
  }

  let bytes = 0;
  const parts: string[] = [];
  function append(fragment: string) {
    bytes += requireText(fragment, maximumBytes - bytes);
    parts.push(fragment);
  }
  append('---\n');
  const written = new Set<string>();
  for (const property of properties) {
    if (!names.has(property.key)) continue;
    if (written.has(property.key)) throw Error('invalid_scoped_note_patch');
    written.add(property.key);
    append(property.text);
    if (!property.text.endsWith('\n')) append('\n');
  }
  const envelope = JSON.stringify({ kind: 'healthmd_daily_capture', record_json: recordJson, version: 1 });
  append(`${kindKey}: daily_capture_v1\n${captureKey}: `);
  append(JSON.stringify(envelope));
  append(`\n${nightCaptureKey}: null\n---\n`);
  if (injectSections) append(markdownBody);
  return parts.join('');
}
