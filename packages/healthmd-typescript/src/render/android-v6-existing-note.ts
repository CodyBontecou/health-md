import { exactScalars } from '../encoding/numbers.js';
import { writeScopedNoteStage } from './scoped-note-frontmatter.js';

export const maximumAndroidV6NoteRequestBytes = 16_384;

interface Frontmatter {
  opening: string;
  closing: string;
  suffix: string;
  lines: string[];
  ending: '\r\n' | '\n';
}

function refuse(): never {
  throw Error('unsupported_android_v6_existing_note');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse();
  return value as Record<string, unknown>;
}

function json(text: string): unknown {
  try { return JSON.parse(text); } catch { return refuse(); }
}

function frontmatter(text: string): Frontmatter {
  const opening = /^---(\r\n|\n)/u.exec(text);
  if (!opening) refuse();
  const ending = opening[1] as Frontmatter['ending'];
  const lines: string[] = [];
  let offset = opening[0].length;
  while (offset < text.length) {
    const next = text.indexOf('\n', offset);
    if (next < 0) refuse();
    const end = next + 1;
    const physical = text.slice(offset, end);
    if (!physical.endsWith(ending)) refuse();
    const line = physical.slice(0, -ending.length);
    if (line.includes('\r')) refuse();
    if (line === '---') return { opening: opening[0], closing: physical, suffix: text.slice(end), lines, ending };
    lines.push(line);
    offset = end;
  }
  return refuse();
}

const property = /^([A-Za-z_][A-Za-z0-9_-]*): (.*)$/u;
const managed = /^healthmd_(?:injection_kind|daily_injection_v[12])$/u;
const ambiguousKey = /^(?:null|true|false|yes|no|on|off|y|n)$/iu;

function incoming(lines: readonly string[], ownerDate: string, timezone: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const match = property.exec(line);
    if (!match || fields.has(match[1]!)
        || !(/^(?:steps|sleep_[a-z_]+)$/u.test(match[1]!) || managed.test(match[1]!))) refuse();
    fields.set(match[1]!, match[2]!);
  }
  if (fields.get('healthmd_injection_kind') !== 'daily_capture_v1'
      || fields.get('healthmd_daily_injection_v2') !== 'null') refuse();
  const raw = json(fields.get('healthmd_daily_injection_v1') ?? '');
  if (typeof raw !== 'string') refuse();
  const envelope = object(json(raw));
  if (envelope.kind !== 'healthmd_daily_capture' || envelope.version !== 1
      || typeof envelope.record_json !== 'string') refuse();
  const record = object(json(envelope.record_json));
  const context = object(record.time_context);
  if (record.schema !== 'healthmd.health_data' || record.schema_version !== 6
      || record.schema_profile !== 'android-sleep-v6' || record.date !== ownerDate
      || context.calendar_timezone !== timezone || context.sleep_day_attribution !== 'morning_ends') refuse();
  return fields;
}

/** Private frontmatter-only comparison for a preexisting note and an admitted native v6 patch. */
export function renderAndroidV6ExistingNote(request: Uint8Array): Uint8Array {
  if (request.length === 0 || request.length > maximumAndroidV6NoteRequestBytes) refuse();
  const decoded = exactScalars.decodeUtf8(request);
  if (decoded === undefined) refuse();
  const input = object(json(decoded));
  const { existing, patch, ownerDate, calendarTimezone } = input;
  if (Object.keys(input).length !== 4 || typeof existing !== 'string' || typeof patch !== 'string'
      || typeof ownerDate !== 'string' || typeof calendarTimezone !== 'string'
      || /\0/u.test(existing) || /\0/u.test(patch)) refuse();
  const note = frontmatter(existing);
  const generated = frontmatter(patch);
  if (generated.suffix !== '') refuse();
  const fields = incoming(generated.lines, ownerDate, calendarTimezone);
  const ids = new Map<string, number>();
  function id(name: string): number {
    const previous = ids.get(name);
    if (previous !== undefined) return previous;
    const next = ids.size;
    ids.set(name, next);
    return next;
  }
  const previous: (string | { key: number; text: string })[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < note.lines.length; index++) {
    const line = note.lines[index]!;
    if (line === '' || line.startsWith('#')) {
      previous.push(line + note.ending);
      continue;
    }
    const match = property.exec(line);
    if (!match || ambiguousKey.test(match[1]!) || seen.has(match[1]!)) refuse();
    const name = match[1]!, value = match[2]!;
    if (name === 'schema' && value.startsWith('healthmd.health_data')) refuse();
    seen.add(name);
    let text = line + note.ending;
    if (/^[|>][-+]?$/u.test(value) && !fields.has(name)) {
      while (note.lines[index + 1]?.startsWith(' ')) text += note.lines[++index]! + note.ending;
    } else if (note.lines[index + 1]?.startsWith(' ')) {
      refuse();
    }
    previous.push({ key: id(name), text });
  }
  const chunks: string[] = [];
  const { opening, closing, suffix, ending } = note;
  writeScopedNoteStage({
    kind: 'frontmatter', plan: {
      kind: 'splice', opening, closing, suffix, lineEnding: ending, existing: previous,
      incoming: [...fields].map(([name, value]) => ({ key: id(name), lines: [`${name}: ${value}`] })),
    },
  }, {
    utf8ByteLength(fragment) { return exactScalars.encodeUtf8(fragment)?.length ?? refuse(); },
    write(fragment) { chunks.push(fragment); },
  });
  return exactScalars.encodeUtf8(chunks.join('')) ?? refuse();
}
