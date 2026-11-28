import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { losslessJson } from '../../encoding/json.js';
import { exactScalars } from '../../encoding/numbers.js';
import type { JsonValue } from '../../encoding/types.js';
import { encodeUtf8 } from '../../encoding/utf8.js';
import { calendarZoneTableIds } from '../../generated/calendar-zone-table-ids.js';
import { renderPathCollisionKey } from '../../render/unicode.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';
import { dailyTextPresentation, fields, invalidDailyRequest as invalid, list, presentationSettings, string }
  from './apple-v11-daily-presentation.js';
import type { DailyFormat } from './apple-v11-daily-presentation.js';

type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

const profile = 'apple_health_data_v11';
const registry = '0136dc5096e7cfc7030ec92286f1bbe9422e8b0bbbc0fa16924d45fe9124d337';
export const maximumAppleV11DailyJsonBytes = 2 * 1024 * 1024;
const calendars = new Set(calendarZoneTableIds.map(([name]) => name));

function orderedMembers(root: Map<string, JsonValue>) {
  if (string(root.get('value_type')) !== 'object') return invalid();
  const members = new Map<string, JsonValue>();
  for (const entry of list(root.get('entries'), 4_096)) {
    const pair = fields(entry, 2);
    const key = string(pair.get('key'));
    const value = pair.get('value');
    // Public field keys are ASCII. Custom metadata with non-ASCII keys needs the
    // incumbent Rust lowercase table before it can join this comparison scope.
    if (!/^[\x01-\x7f]+$/u.test(key) || key.length > 65_536 || !value || members.has(key)) invalid();
    members.set(key, value);
  }
  return members;
}

function quoted(text: string) {
  const bytes = encodeUtf8(text);
  if (bytes === undefined || bytes.length > 65_536 || text.includes('\0')) invalid();
  return JSON.stringify(text).replaceAll('/', '\\/');
}

function render(value: JsonValue | undefined, append: (text: string) => void, depth = 0): void {
  if (depth > 64 || value?.kind !== 'object') return invalid();
  const fieldsMap = fields(value, value.entries.length);
  const kind = string(fieldsMap.get('value_type'));
  if (fieldsMap.size !== (kind === 'null' ? 1 : 2)) return invalid();
  if (kind === 'null') return append('null');
  if (kind === 'string') return append(quoted(string(fieldsMap.get('value'))));
  if (kind === 'boolean') {
    const token = fieldsMap.get('value');
    if (token?.kind !== 'boolean') return invalid();
    return append(token.value ? 'true' : 'false');
  }
  if (kind === 'number') {
    const decimal = string(fieldsMap.get('decimal'));
    if (decimal.length > 64 || exactScalars.parseSerdeNumber(decimal) === undefined) return invalid();
    return append(decimal);
  }
  const indent = '  '.repeat(depth);
  const prefix = indent + '  ';
  if (kind === 'array') {
    append('[\n');
    for (const [index, item] of list(fieldsMap.get('items'), 100_000).entries()) {
      append((index === 0 ? '' : ',\n') + prefix);
      render(item, append, depth + 1);
    }
    return append('\n' + indent + ']');
  }
  if (kind === 'object') {
    const entries = [...orderedMembers(fieldsMap)].sort(([left], [right]) =>
      exactScalars.compareStrings(left.toLowerCase(), right.toLowerCase()) || exactScalars.compareStrings(left, right));
    append('{\n');
    for (const [index, [key, member]] of entries.entries()) {
      append((index === 0 ? '' : ',\n') + prefix + quoted(key) + ' : ');
      render(member, append, depth + 1);
    }
    return append('\n' + indent + '}');
  }
  return invalid();
}

function requireOrderedScalar(value: JsonValue | undefined, expected: string, kind = 'string') {
  const token = fields(value, 2);
  if (string(token.get('value_type')) !== kind ||
      string(token.get(kind === 'number' ? 'decimal' : 'value')) !== expected) invalid();
}

function documentBytes(document: JsonValue | undefined, calendar: string, remaining: number, checkpoint: () => void) {
  const root = orderedMembers(fields(document, 2));
  requireOrderedScalar(root.get('schema'), 'healthmd.health_data');
  requireOrderedScalar(root.get('schema_version'), '11', 'number');
  requireOrderedScalar(root.get('schema_profile'), 'apple-v11');
  const context = orderedMembers(fields(root.get('time_context'), 2));
  for (const [key, value] of Object.entries({
    calendar_timezone: calendar, timestamp_timezone: 'UTC', sleep_day_attribution: 'morning_ends',
    sleep_owner_day_rule: 'session_end_date', sleep_interval_clipping: 'none',
  })) requireOrderedScalar(context.get(key), value);
  const chunks: string[] = [];
  render(document, text => {
    checkpoint();
    const bytes = encodeUtf8(text);
    if (bytes === undefined || bytes.length > remaining) invalid();
    remaining -= bytes.length;
    chunks.push(text);
  });
  return encodeUtf8(chunks.join('')) ?? invalid();
}

const artifactFormat = {
  csv: { extension: '.csv', media: 'text/csv; charset=utf-8' },
  json: { extension: '.json', media: 'application/json' },
  markdown: { extension: '.md', media: 'text/markdown; charset=utf-8' },
  obsidian_bases: { extension: '.md', media: 'text/markdown; charset=utf-8' },
};

function checkedPath(path: string, format: DailyFormat) {
  const bytes = encodeUtf8(path);
  if (bytes === undefined || bytes.length > 4_096 || !path.endsWith(artifactFormat[format].extension) ||
      /^[A-Za-z]:/u.test(path) || /[\\{}\u0000-\u001f\u007f-\u009f]/u.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) return invalid();
  return renderPathCollisionKey(path) ?? invalid();
}

/** Plans artifacts for trusted native daily presentation frames and resolved paths. */
export async function planAppleV11DailyJson(input: Uint8Array, sha256: Sha256, cancellation: CancellationProbe) {
  function checkpoint() {
    if (cancellation.isCancelled()) throw Error('cancelled');
  }
  async function digest(chunks: readonly Uint8Array[]) {
    checkpoint();
    let value: string;
    try {
      value = await sha256(chunks);
    } catch {
      checkpoint();
      throw Error('hash_unavailable');
    }
    checkpoint();
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/u.test(value)) throw Error('hash_unavailable');
    return value;
  }

  checkpoint();
  const parsed = await losslessJson.parse(input, { maximumBytes: maximumAppleV11DailyJsonBytes, yieldToHost: async () => checkpoint() });
  if (!parsed.ok) return invalid();
  const request = fields(parsed.value);
  const version = request.get('interface_version');
  const legacy = version?.kind === 'number' && version.lexeme === '1';
  const combined = version?.kind === 'number' && version.lexeme === '2';
  if (!(legacy || combined) || request.size !== (combined ? 10 : 9) ||
      string(request.get('schema')) !== (legacy ? 'healthmd.apple_v11_daily_json_comparison' : 'healthmd.apple_v11_daily_comparison') ||
      string(request.get('profile')) !== profile || string(request.get('registry_sha256')) !== registry ||
      string(request.get('write_mode')) !== 'overwrite') return invalid();
  const calendar = string(request.get('calendar_timezone'));
  const requestId = string(request.get('request_id'));
  const sessionId = string(request.get('session_id'));
  const settings = combined ? presentationSettings(request.get('presentation')) : undefined;
  const formats: readonly DailyFormat[] = settings?.formats ?? ['json'];
  if (!calendars.has(calendar) || ![requestId, sessionId].every(id => /^[A-Za-z0-9_-]{1,128}$/u.test(id))) invalid();
  const paths = new Set<string>();
  let previousOwner = '';
  let total = 0;
  const documents: { path: string; bytes: Uint8Array; format: DailyFormat }[] = [];
  for (const raw of list(request.get('days'), 31)) {
    checkpoint();
    const day = fields(raw, combined ? 4 : 3);
    const owner = string(day.get('owner_date'));
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(owner) || !parseAgentDataStoredDate(owner) || owner <= previousOwner) invalid();
    previousOwner = owner;
    const presentation = settings && dailyTextPresentation(day.get('presentation'), owner, calendar, settings);
    const resolved = combined ? fields(day.get('paths'), formats.length) : undefined;
    const root = day.get('json_root');
    if (!formats.includes('json') && root?.kind !== 'null') invalid();
    for (const format of formats) {
      const path = string(resolved ? resolved.get(format) : day.get('relative_path'));
      const collision = checkedPath(path, format);
      if (paths.has(collision)) invalid();
      paths.add(collision);
      const available = maximumAppleV11DailyJsonBytes - total;
      const bytes = format === 'json' ? documentBytes(root, calendar, available, checkpoint)
        : presentation ? encodeUtf8(await presentation(format, available, checkpoint)) ?? invalid() : invalid();
      if (bytes.length > available) invalid();
      total += bytes.length;
      documents.push({ path, bytes, format });
    }
  }

  const items = [];
  for (const { path, bytes, format } of documents) {
    const { media } = artifactFormat[format];
    const contentDigest = await digest([bytes.slice()]);
    const identity = [encodeUtf8('healthmd.artifact_id.v1\0')!];
    for (const field of [requestId, sessionId, profile, path, media, 'overwrite', contentDigest]) {
      const encoded = encodeUtf8(field)!;
      const length = new Uint8Array(8);
      new DataView(length.buffer).setUint32(4, encoded.length, false);
      identity.push(length, encoded);
    }
    items.push({ artifact_id: await digest(identity), relative_path: path, media_type: media, write_mode: 'overwrite',
      byte_count: bytes.length, sha256: contentDigest });
  }
  return {
    plan: { schema: 'healthmd.artifact_plan', artifact_plan_version: 2, request_id: requestId, session_id: sessionId,
      profile, items, total_byte_count: total },
    artifactBytes: documents.map(document => document.bytes),
  };
}
