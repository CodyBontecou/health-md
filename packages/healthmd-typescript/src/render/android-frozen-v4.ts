import type { JsonValue, ExactScalarCodec } from '../encoding/types.js';
import type { AndroidFrozenV4RenderDependencies, AndroidFrozenV4Renderer, OwnedSemanticResult, ShadowFinishedPlan, ShadowPlannedArtifact } from './android-frozen-v4.types.js';
import type { CancellationProbe, Sha256Handle, SpoolHandle } from '../operations/android-frozen-daily-shadow.types.js';
import { renderPathCollisionKey } from './unicode.js';
import { shadowDomainPolicy } from '../generated/shadow-domain-policy.js';
import { inventories } from '../generated/registry.js';
import { ShapeFailure, decodeBatch, decodeConfig, nil, get, t, a, b, n, text, list, fields, strings, quote, scalarJson, object, array, str, type V } from './android-frozen-v4-model.js';
import { renderFragments, renderApiDaysFragments } from './android-frozen-v4-format.js';
import { RenderFailure, fail, utf8, type Code } from './android-frozen-v4-errors.js';
export { RenderFailure } from './android-frozen-v4-errors.js';
const control = /[\u0000-\u001f\u007f-\u009f]/u;
const reservedFM = new Set(['schema', 'schema_version', 'healthmd_schema_profile', 'date', 'type', 'raw_capture_status', 'time_context', 'unit_system', 'units']);
const reservedJSON = new Set(['schema', 'schema_version', 'schemaProfile', 'schemaVersion', 'date', 'type', 'time_context', 'unit_system', 'units', 'raw_capture_status']);
const profile = 'android_frozen_v4';
const limits = {
  config: 262144,
  semantic: 33554432,
  batch: 2097152,
  artifact: 8388608,
  total: 33554432
};
function small(value: string, s: ExactScalarCodec, optional = false): void {
  if (!optional && value === '' || utf8(value, s).length > 65536 || value.includes('\0')) fail('invalid_render_batch');
}
function identifier(value: string, s: ExactScalarCodec): boolean {
  return value !== '' && utf8(value, s).length <= 128 && !/[\/\\\0{}]/u.test(value) && !control.test(value);
}
export function validatePath(value: string, s: ExactScalarCodec): void {
  if (!value || utf8(value, s).length > 4096 || value.startsWith('/') || value.endsWith('/') || /^[a-zA-Z]:/u.test(value) || /[\\\0{}]/u.test(value) || control.test(value) || value.split('/').some(p => !p || p === '.' || p === '..')) fail('invalid_artifact_path');
}
const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;
interface ApiOutcome {
  readonly date: string;
  readonly day: V | null;
}
function replace(v: V, changes: Readonly<Record<string, V>>): V {
  return object(fields(v).map(entry => ({ key: entry.key, value: Object.hasOwn(changes, entry.key) ? changes[entry.key]! : entry.value })));
}
function scopedApiConfig(config: V, outcomes: readonly ApiOutcome[]): V {
  const api = get(config, 'api');
  const dates = new Set(outcomes.map(outcome => outcome.date));
  return replace(config, { api: replace(api, {
    date_range_start: str(outcomes[0]!.date),
    date_range_end: str(outcomes[outcomes.length - 1]!.date),
    failed_date_details: array(a(api, 'failed_date_details').filter(failure => dates.has(t(failure, 'owner_date'))))
  }) });
}
async function apiByteCount(config: V, days: readonly V[], deps: AndroidFrozenV4RenderDependencies): Promise<bigint> {
  let count = 0n;
  for (const fragment of renderApiDaysFragments(config, days, deps.scalars)) {
    let at = 0;
    while (at < fragment.length) {
      let end = Math.min(at + 16384, fragment.length);
      if (end < fragment.length && fragment.charCodeAt(end - 1) >= 0xd800 && fragment.charCodeAt(end - 1) <= 0xdbff) end--;
      count += BigInt(utf8(fragment.slice(at, end), deps.scalars).length);
      at = end;
      // The host can retire the runtime; this is not an additional domain probe.
      await deps.ports.yieldToHost();
    }
  }
  return count;
}
function dateParts(date: string): [number, number, number] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!match) fail('invalid_artifact_path');
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
// Chrono 0.4.45 %Y-%m-%d accepts signed extended years, nonpadding and
// Rust whitespace before numeric fields; trailing input remains invalid.
// This boundary deliberately differs from semantic civil-date admission.
function validateOwnerDate(value: string): number {
  const space = '[\\u0009-\\u000d \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]*';
  const match = new RegExp('^' + space + '([+-][0-9]+|[0-9]{1,4})-' + space + '([0-9]{1,2})-' + space + '([0-9]{1,2})$', 'u').exec(value);
  if (!match || match[0] !== value) fail('invalid_render_batch');
  const year = Number(match[1]),
    month = Number(match[2]),
    day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!Number.isFinite(year) || year < -262143 || year > 262142 || month < 1 || month > 12 || day < 1 || day > days[month - 1]!) fail('invalid_render_batch');
  return serial(year, month, day);
}
// Chrono 0.4.45 parse_from_rfc3339: fixed-width ASCII civil/time fields,
// T/t/space, Z/z or offsets through 23:59 (including U+2212 minus), fractional digits and leap seconds.
// Validation only: retain the original clock string, including every fractional digit.
function rfc3339(value: string): boolean {
  const match = /^([0-9]{4}-[0-9]{2}-[0-9]{2})[Tt ]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?(?:[Zz]|[+\-\u2212]([0-9]{2}):([0-9]{2}))$/u.exec(value);
  if (!match || match[0] !== value || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 60 ||
      (match[5] !== undefined && (Number(match[5]) > 23 || Number(match[6]) > 59))) return false;
  try { validateOwnerDate(match[1]!); return true; } catch { return false; }
}
function validateApi(api: V, s: ExactScalarCodec): void {
  let start: number, end: number;
  try {
    start = validateOwnerDate(t(api, 'date_range_start'));
    end = validateOwnerDate(t(api, 'date_range_end'));
  } catch { fail('invalid_render_config'); }
  const encoded = get(api, 'max_encoded_bytes');
  if (!b(api, 'enabled') || n(api, 'envelope_version') === 0 || n(api, 'max_days_per_batch') === 0 ||
      n(api, 'max_days_per_batch') > 7 || encoded.kind !== 'number' || BigInt(encoded.lexeme) === 0n ||
      !rfc3339(t(api, 'exported_at')) || !identifier(t(api, 'source'), s) || start > end ||
      a(api, 'failed_date_details').length > 10000 || a(api, 'external_records').length > 10000 ||
      (get(api, 'external_record_schema').kind === 'null') !== (get(api, 'external_record_schema_version').kind === 'null')) fail('invalid_render_config');
  for (const failure of a(api, 'failed_date_details')) {
    try { validateOwnerDate(t(failure, 'owner_date')); } catch { fail('invalid_render_config'); }
    if (!rfc3339(t(failure, 'timestamp')) || !identifier(t(failure, 'reason'), s)) fail('invalid_render_config');
    const details = get(failure, 'error_details');
    if (details.kind !== 'null') small(text(details), s, true);
  }
  for (const external of a(api, 'external_records')) {
    try { validateOwnerDate(t(external, 'owner_date')); } catch { fail('invalid_render_config'); }
    publicValid(get(external, 'value'), s);
  }
  if (n(api, 'envelope_version') !== 1 || t(api, 'source') !== 'android' || a(api, 'external_records').length ||
      get(api, 'external_record_schema').kind !== 'null') fail('unsupported_render_operation');
}
function serial(y: number, m: number, d: number): number {
  const year = y - (m <= 2 ? 1 : 0),
    era = Math.floor(year / 400),
    yoe = year - era * 400;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1 - 719468;
}
export function resolveTemplate(template: string, date: string): string {
  const [y, m, d] = dateParts(date);
  const current = serial(y, m, d),
    weekday = ((current + 3) % 7 + 7) % 7;
  let weekYear = y;
  const weekOne = (year: number) => {
    const jan4 = serial(year, 1, 4);
    return jan4 - ((jan4 + 3) % 7 + 7) % 7;
  };
  if (current < weekOne(y)) weekYear--;else if (current >= weekOne(y + 1)) weekYear++;
  const values: Record<string, string> = {
    date,
    year: String(y).padStart(4, '0'),
    YR: String(y % 100).padStart(2, '0'),
    month: String(m).padStart(2, '0'),
    day: String(d).padStart(2, '0'),
    weekday: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][weekday]!,
    monthName: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]!,
    quarter: 'Q' + String(Math.floor((m - 1) / 3) + 1),
    week: String(Math.floor((current - weekOne(weekYear)) / 7) + 1).padStart(2, '0'),
    weekYear: String(weekYear).padStart(4, '0'),
    profile
  };
  let result = template;
  for (const [key, value] of Object.entries(values)) result = result.split('{' + key + '}').join(value);
  if (/[{}]/u.test(result)) fail('invalid_artifact_path');
  return result;
}
function validateTemplates(c: V, s: ExactScalarCodec): void {
  const paths = get(c, 'paths');
  for (const key of ['filename_template', 'folder_template']) {
    const raw = t(paths, key);
    if (key === 'filename_template' && !raw || utf8(raw, s).length > 4096 || /[\\\0]/u.test(raw)) fail('invalid_render_config');
    if (raw) {
      try {
        const resolved = resolveTemplate(raw, '2026-07-25');
        if (key === 'filename_template' && resolved.includes('/')) fail('invalid_render_config');
        validatePath(resolved, s);
      } catch (error) {
        if (error instanceof RenderFailure) fail('invalid_render_config');
        throw error;
      }
    }
  }
  const suffix = t(paths, 'bases_suffix');
  if (suffix && (utf8(suffix, s).length > 256 || /[\/\\\0]/u.test(suffix))) fail('invalid_render_config');
  for (const value of [t(paths, 'base_directory'), t(paths, 'rollup_directory'), ...fields(get(paths, 'format_folders')).map(e => text(e.value))]) if (value) {
    if (/[{}]/u.test(value)) fail('invalid_render_config');
    validatePath(value, s);
  }
}
interface RegistryDocument {
  registry_version: number;
  profiles: readonly {
    id: string;
    profile_revision: number;
    outputs: readonly {
      key: string;
      selection_id?: string;
      selection_ids?: readonly string[];
    }[];
  }[];
  metrics: readonly {
    android: {
      status: string;
      selection_id?: string;
      category_id?: string;
    };
  }[];
}
const documents = inventories as unknown as readonly {
  sha256: string;
  document: RegistryDocument;
}[];
function validateDefaultStepsApiRange(c: V, semantic: V, s: ExactScalarCodec): void {
  const api = get(c, 'api'), target = get(api, 'max_encoded_bytes'), paths = get(c, 'paths');
  const days = a(semantic, 'days');
  if (t(c, 'calendar_time_zone') !== 'UTC' || strings(get(c, 'formats')).length !== 1 ||
      t(c, 'unit_system') !== 'metric' || !b(c, 'include_metadata') || !b(c, 'group_by_category') ||
      b(c, 'include_platform_extensions') || t(c, 'raw_capture_status') !== 'not_requested' ||
      fields(get(c, 'custom_frontmatter')).length || a(c, 'placeholder_frontmatter').length ||
      a(c, 'disabled_frontmatter_keys').length ||
      t(paths, 'base_directory') !== 'health' || t(paths, 'filename_template') !== '{date}' ||
      t(paths, 'folder_template') !== '' || t(get(paths, 'format_folders'), 'json') !== '' ||
      n(api, 'max_days_per_batch') !== 7 || target.kind !== 'number' || target.lexeme !== '8388608' ||
      a(api, 'failed_date_details').length || a(semantic, 'retained_extensions').length ||
      n(semantic, 'records_accepted') !== days.length || n(semantic, 'records_filtered') !== 0) fail('host_scope_unsupported');
  // A shortened input for an eight-day request remains outside the new scope.
  // The existing eight-day operation still validates coverage at finish.
  if (days.length < 8 &&
      validateOwnerDate(t(api, 'date_range_end')) - validateOwnerDate(t(api, 'date_range_start')) + 1 !== days.length) fail('host_scope_unsupported');
  for (const day of days) {
    const values = a(day, 'values'), value = values[0];
    if (values.length !== 1 || value === undefined || t(value, 'output_key') !== 'steps' ||
        t(value, 'semantic_id') !== 'steps' || t(value, 'aggregation') !== 'pass_through' ||
        a(value, 'source_record_ids').length !== 1) fail('host_scope_unsupported');
    const measured = get(value, 'value');
    if (t(measured, 'value_type') !== 'number' || t(get(measured, 'unit'), 'id') !== 'count') fail('host_scope_unsupported');
    const number = get(measured, 'number');
    if (t(number, 'representation') !== 'signed_integer') fail('host_scope_unsupported');
    const count = s.parseI64(t(number, 'decimal'));
    if (count === undefined || count <= 0n || count > 2147483647n) fail('host_scope_unsupported');
  }
}
function validateConfig(c: V, semantic: V, s: ExactScalarCodec, operation: 'local_overwrite' | 'local_append' | 'local_direct_update' | 'local_weight_entry' | 'api_v1'): Map<string, Set<string>> {
  const successor = ['apple_health_data_v11', 'android_sleep_v6'].includes(t(c, 'profile'));
  if (n(c, 'render_input_version') !== (successor ? 2 : 1)) fail('unsupported_render_input_version');
  if (n(c, 'artifact_plan_version') !== (successor ? 2 : 1)) fail('unsupported_artifact_plan_version');
  const inventory = documents.find(item => item.sha256 === t(c, 'registry_sha256')),
    raw = inventory?.document.profiles.find(p => p.id === t(c, 'profile'));
  const retained = inventory === documents[0],
    current = inventory === documents[1];
  const authorityProfile = retained ? ['apple_health_data_v7', 'android_frozen_v4', 'android_analytical_v5'].includes(t(c, 'profile')) : current ? ['apple_health_data_v8', 'android_frozen_v4', 'android_analytical_v5'].includes(t(c, 'profile')) : successor;
  const admittedRevision = authorityProfile && n(c, 'render_profile_revision') === (retained ? 1 : 2) && (n(c, 'profile_revision') === 1 || n(c, 'profile_revision') === 2 && t(c, 'profile').startsWith('apple_') && !retained);
  if (!raw || !admittedRevision) fail('unsupported_render_profile_revision');
  const md = get(c, 'markdown'),
    fm = get(c, 'frontmatter');
  if (t(c, 'schema') !== 'healthmd.render_session_config' || n(c, 'canonical_model_version') !== (successor ? 2 : 1) || inventory!.document.registry_version !== n(c, 'registry_version') || t(semantic, 'schema') !== 'healthmd.semantic_result' || n(semantic, 'canonical_model_version') !== n(c, 'canonical_model_version') || n(semantic, 'semantic_input_version') !== (successor ? 2 : 1) || t(semantic, 'registry_sha256') !== t(c, 'registry_sha256') || n(semantic, 'profile_revision') !== n(c, 'profile_revision') || t(semantic, 'session_id') !== t(c, 'session_id') || t(semantic, 'profile') !== t(c, 'profile') || t(semantic, 'state') !== 'completed' || t(c, 'locale') !== 'en-US' || !identifier(t(c, 'request_id'), s) || !identifier(t(c, 'session_id'), s) || !t(c, 'calendar_time_zone') || a(c, 'formats').length === 0 || a(c, 'formats').length > 4 || utf8(t(c, 'raw_capture_status'), s).length > 32 || n(md, 'section_header_level') === 0 || n(md, 'section_header_level') > 6 || !t(md, 'bullet') || utf8(t(md, 'bullet'), s).length > 8 || !identifier(t(fm, 'date_key'), s) || !identifier(t(fm, 'type_key'), s) || utf8(t(fm, 'type_value'), s).length > 65536 || t(fm, 'type_value').includes('\0') || fields(get(c, 'custom_frontmatter')).length > 256 || a(c, 'placeholder_frontmatter').length > 256 || a(c, 'disabled_frontmatter_keys').length > 512) fail('invalid_render_config');
  if (!(shadowDomainPolicy.accepted_time_zone_labels as readonly string[]).includes(t(c, 'calendar_time_zone'))) fail('invalid_render_config');
  if (a(semantic, 'rollups').length || get(c, 'rollups').kind !== 'null') fail('unsupported_render_operation');
  if (!['complete', 'partial', 'not_requested', 'legacy_unavailable'].includes(t(c, 'raw_capture_status'))) fail('invalid_render_config');
  if (operation === 'api_v1' && get(c, 'api').kind !== 'null') validateApi(get(c, 'api'), s);
  if (!unique(strings(get(c, 'formats')))) fail('invalid_render_config');
  const configured = new Set<string>();
  for (const key of [...fields(get(c, 'custom_frontmatter')).map(e => e.key), ...strings(get(c, 'placeholder_frontmatter'))]) {
    small(key, s);
    if (reservedFM.has(key) || configured.has(key)) fail('invalid_render_config');
    configured.add(key);
  }
  const disabled = new Set<string>();
  for (const key of strings(get(c, 'disabled_frontmatter_keys'))) {
    small(key, s);
    if (reservedFM.has(key) || disabled.has(key) || configured.has(key)) fail('invalid_render_config');
    disabled.add(key);
  }
  for (const e of fields(get(c, 'custom_frontmatter'))) small(text(e.value), s, true);
  validateTemplates(c, s);
  // These are destination-neutral candidates; neither grants network or persisted engine authority.
  if (t(c, 'profile') !== profile || t(c, 'write_mode') !== (operation === 'local_append' ? 'append' : operation === 'local_direct_update' ? 'update' : 'overwrite')) fail('host_scope_unsupported');
  const api = get(c, 'api');
  const semanticDays = a(semantic, 'days');
  if (operation === 'local_overwrite' || operation === 'local_append' || operation === 'local_direct_update' || operation === 'local_weight_entry') {
    if (api.kind !== 'null' || semanticDays.length !== 1) fail('host_scope_unsupported');
    if (operation === 'local_weight_entry' && (t(c, 'calendar_time_zone') !== 'UTC' ||
        strings(get(c, 'formats')).length !== 1 || strings(get(c, 'formats'))[0] !== 'json' ||
        b(c, 'include_platform_extensions'))) fail('host_scope_unsupported');
  } else {
    if (api.kind === 'null' || !strings(get(c, 'formats')).includes('json')) fail('host_scope_unsupported');
    const failures = a(api, 'failed_date_details');
    if (semanticDays.length === 1 && failures.length === 0) {
      if (t(api, 'date_range_start') !== t(semanticDays[0]!, 'owner_date') ||
          t(api, 'date_range_end') !== t(semanticDays[0]!, 'owner_date')) fail('host_scope_unsupported');
    } else if (semanticDays.length === 2 && failures.length <= 1) {
      if (t(c, 'calendar_time_zone') !== 'UTC' || strings(get(c, 'formats')).length !== 1) fail('host_scope_unsupported');
      const failure = failures[0];
      if (failure !== undefined) {
        const target = get(api, 'max_encoded_bytes');
        if (n(api, 'max_days_per_batch') !== 7 || target.kind !== 'number' || target.lexeme !== '8388608' ||
            t(failure, 'reason') !== 'no_health_data' || get(failure, 'error_details').kind !== 'null' ||
            t(failure, 'timestamp') !== t(failure, 'owner_date') + 'T00:00:00Z') fail('host_scope_unsupported');
      }
      // Complete date coverage belongs to finish, after both ordinary helper artifacts.
    } else if (semanticDays.length >= 3 && semanticDays.length <= 8) {
      validateDefaultStepsApiRange(c, semantic, s);
    } else if (semanticDays.length === 1 && (failures.length === 1 || failures.length === 2)) {
      if (t(c, 'calendar_time_zone') !== 'UTC' || strings(get(c, 'formats')).length !== 1 ||
          failures.length === 2 && t(failures[0]!, 'owner_date') !== t(failures[1]!, 'owner_date') ||
          failures.some(failure => {
            const details = get(failure, 'error_details');
            return t(failure, 'reason') !== 'no_health_data' ||
              t(failure, 'timestamp') !== t(failure, 'owner_date') + 'T00:00:00Z' ||
              details.kind !== 'null' && /[^\u0020-\u007e]/u.test(text(details));
          })) fail('host_scope_unsupported');
      // Coverage belongs to finish, after ordinary helper formatting/path validation.
    } else if (semanticDays.length === 0 && failures.length === 1) {
      const failure = failures[0]!, details = get(failure, 'error_details');
      const reason = t(failure, 'reason');
      const target = get(api, 'max_encoded_bytes');
      const lockedWithDefaultLimits = reason === 'device_locked' && n(api, 'max_days_per_batch') === 7 &&
        target.kind === 'number' && target.lexeme === '8388608';
      const admittedFailure = reason === 'no_health_data'
        ? details.kind === 'null' || !/[^\u0020-\u007e]/u.test(text(details))
        : details.kind === 'null' && (reason === 'access_denied' || lockedWithDefaultLimits);
      if (t(c, 'calendar_time_zone') !== 'UTC' || n(semantic, 'records_accepted') !== 0 ||
          n(semantic, 'records_filtered') !== 0 || a(semantic, 'retained_extensions').length ||
          strings(get(c, 'formats')).length !== 1 || !admittedFailure ||
          t(failure, 'timestamp') !== t(failure, 'owner_date') + 'T00:00:00Z' ||
          t(api, 'date_range_start') !== t(api, 'date_range_end')) fail('host_scope_unsupported');
      // The owning renderer checks failure/range coverage at finish, after cancellation
      // and final-batch validation. Do not turn that recoverable error into an open error.
    } else fail('host_scope_unsupported');
  }
  const categories = new Map<string, string>();
  for (const m of inventory!.document.metrics) if (m.android.status === 'backed' && m.android.selection_id && m.android.category_id) {
    const raw = m.android.category_id;
    categories.set(m.android.selection_id, raw === 'Body Measurements' ? 'body' : ['Reproductive', 'Reproductive Health'].includes(raw) ? 'reproductive_health' : raw.toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_|_$/gu, ''));
  }
  const output = new Map<string, Set<string>>();
  for (const o of raw.outputs) output.set(o.key, new Set((o.selection_id ? [o.selection_id] : o.selection_ids ?? []).flatMap(id => categories.get(id) ?? [])));
  return output;
}
function publicValid(v: V, s: ExactScalarCodec, depth = 0): void {
  if (depth > 32) fail('invalid_render_batch');
  if (v.kind === 'string') small(v.value, s);
  if (v.kind === 'array') {
    if (v.items.length > 4096) fail('render_limit_exceeded');
    for (const item of v.items) publicValid(item, s, depth + 1);
  }
  if (v.kind === 'object') {
    const map = new Map(fields(v).map(e => [e.key, e.value]));
    if (map.size > 4096) fail('render_limit_exceeded');
    for (const [key, value] of [...map].sort((a, b) => s.compareStrings(a[0], b[0]))) {
      small(key, s);
      publicValid(value, s, depth + 1);
    }
  }
}
function publicMatches(publicValue: V, semantic: V, s: ExactScalarCodec): boolean {
  const kind = t(semantic, 'value_type');
  if (kind === 'number') {
    if (publicValue.kind !== 'number') return false;
    const parsed = s.parseSerdeNumber(publicValue.lexeme);
    if (!parsed) return false;
    const expected = get(semantic, 'number'),
      representation = t(expected, 'representation');
    if (representation === 'binary64') {
      const f = parsed.representation === 'binary64' ? s.binary64FromBits(parsed.bits) : Number(parsed.decimal);
      return f !== undefined && s.binary64Bits(f) === t(expected, 'bits');
    }
    const decimal = t(expected, 'decimal'),
      integer = representation === 'signed_integer' ? s.parseI64(decimal) : s.parseU64(decimal);
    if (integer === undefined) fail('invalid_semantic_result');
    return parsed.representation !== 'binary64' && BigInt(parsed.decimal) === integer && (representation === 'signed_integer' || integer >= 0n);
  }
  if (kind === 'text') return publicValue.kind === 'string' && publicValue.value === t(semantic, 'text');
  if (kind === 'boolean') return publicValue.kind === 'boolean' && publicValue.value === b(semantic, 'boolean');
  return publicValue.kind === 'array' && publicValue.items.length === a(semantic, 'items').length && publicValue.items.every((item, i) => item.kind === 'string' && item.value === text(a(semantic, 'items')[i]!));
}
async function validateOrdered(v: V, deps: AndroidFrozenV4RenderDependencies, depth = 0): Promise<void> {
  if (depth > 64) fail('render_limit_exceeded');
  const type = t(v, 'value_type'),
    s = deps.scalars;
  if (type === 'number') {
    const decimal = t(v, 'decimal'),
      parsed = await deps.json.parse(utf8(decimal, s), {
        maximumBytes: 2097152,
        yieldToHost: () => deps.ports.yieldToHost()
      });
    if (!parsed.ok || parsed.value.kind !== 'number' || utf8(decimal, s).length > 64) fail('invalid_render_batch');
  } else if (type === 'string') small(t(v, 'value'), s, true);else if (type === 'array') {
    if (a(v, 'items').length > 100000) fail('render_limit_exceeded');
    for (const item of a(v, 'items')) await validateOrdered(item, deps, depth + 1);
  } else if (type === 'object') {
    const entries = a(v, 'entries');
    if (entries.length > 4096) fail('render_limit_exceeded');
    const keys = new Set<string>();
    for (const entry of entries) {
      small(t(entry, 'key'), s);
      if (keys.has(t(entry, 'key'))) fail('invalid_render_batch');
      keys.add(t(entry, 'key'));
      await validateOrdered(get(entry, 'value'), deps, depth + 1);
    }
  }
}
function matchesDefaultStepsApiDocument(day: V, root: V, count: string): boolean {
  const metric = a(day, 'metrics')[0]!;
  const [category, field] = strings(get(metric, 'json_path'));
  if (category !== 'activity' || field !== 'steps' || a(metric, 'json_path').length !== 2 ||
      t(metric, 'unit') !== 'count' || root.kind === 'null' || t(root, 'value_type') !== 'object') return false;
  const entries = a(root, 'entries');
  if (entries.length !== 4) return false;
  const expected = [['date', t(day, 'owner_date')], ['type', 'health-data'], ['units', 'metric']];
  if (!expected.every(([key, value], index) => {
    const entry = entries[index]!, scalar = get(entry, 'value');
    return t(entry, 'key') === key && t(scalar, 'value_type') === 'string' && t(scalar, 'value') === value;
  })) return false;
  const activity = entries[3]!, value = get(activity, 'value');
  if (t(activity, 'key') !== 'activity' || t(value, 'value_type') !== 'object') return false;
  const fields = a(value, 'entries'), steps = fields[0];
  if (fields.length !== 1 || steps === undefined || t(steps, 'key') !== 'steps') return false;
  const number = get(steps, 'value');
  return t(number, 'value_type') === 'number' && t(number, 'decimal') === count;
}
async function validateDay(day: V, c: V, semantic: V, categories: Map<string, Set<string>>, deps: AndroidFrozenV4RenderDependencies): Promise<void> {
  const s = deps.scalars,
    date = t(day, 'owner_date');
  validateOwnerDate(date);
  const semanticDay = a(semantic, 'days').find(d => t(d, 'owner_date') === date);
  if (!semanticDay) fail('render_presentation_mismatch');
  if (utf8(t(day, 'title'), s).length > 65536) fail('render_limit_exceeded');
  if (get(day, 'archive_diagnostics').kind !== 'null') fail('invalid_render_batch');
  if (get(day, 'native_details').kind !== 'null') {
    const docs = get(day, 'profile_documents');
    if (get(docs, 'markdown_body').kind !== 'null' || get(docs, 'csv_rows').kind !== 'null') fail('render_presentation_mismatch');
    fail('invalid_render_batch');
  }
  const accepted = new Map(a(semanticDay, 'values').map(v => [t(v, 'output_key'), get(v, 'value')]));
  const keys = new Set<string>(),
    ordinals = new Set<number>(),
    frontmatter = new Set<string>();
  for (const metric of a(day, 'metrics')) {
    const key = t(metric, 'output_key'),
      value = accepted.get(key),
      path = strings(get(metric, 'json_path'));
    if (!value || !categories.get(key)?.has(t(metric, 'category_id')) || !publicMatches(get(metric, 'public_value'), value, s) || keys.has(key) || ordinals.has(n(metric, 'ordinal')) || frontmatter.has(t(metric, 'frontmatter_key')) || reservedFM.has(t(metric, 'frontmatter_key')) || !path.length || path.length > 3) fail('render_presentation_mismatch');
    keys.add(key);
    ordinals.add(n(metric, 'ordinal'));
    frontmatter.add(t(metric, 'frontmatter_key'));
    for (const field of ['output_key', 'category_id', 'category_label', 'label', 'frontmatter_key', 'display_value']) small(t(metric, field), s);
    small(t(metric, 'unit'), s, true);
    if (get(metric, 'human_presentation').kind !== 'null') fail('render_presentation_mismatch');
    for (const part of path) small(part, s);
    if (reservedJSON.has(path[0]!)) fail('render_presentation_mismatch');
    publicValid(get(metric, 'public_value'), s);
  }
  if (keys.size !== accepted.size) fail('render_presentation_mismatch');
  const fieldKeys = new Set<string>();
  for (const field of a(day, 'bases_frontmatter_fields')) {
    small(t(field, 'key'), s);
    small(t(field, 'value'), s, true);
    if (fieldKeys.has(t(field, 'key'))) fail('invalid_render_batch');
    fieldKeys.add(t(field, 'key'));
  }
  const blockKeys = new Set<string>();
  for (const block of a(day, 'bases_frontmatter_blocks')) {
    const key = t(block, 'key');
    small(key, s);
    if (blockKeys.has(key) || fieldKeys.has(key) || !a(block, 'lines').length || a(block, 'lines').length > 4096) fail('invalid_render_batch');
    blockKeys.add(key);
    for (const line of strings(get(block, 'lines'))) small(line, s, true);
  }
  for (const extension of a(day, 'extensions')) {
    if (!b(c, 'include_platform_extensions')) fail('render_extension_not_retained');
    const retained = a(semantic, 'retained_extensions').find(r => t(get(r, 'extension'), 'retention_token') === t(extension, 'retention_token') && t(r, 'owner_date') === date);
    if (!retained) fail('render_extension_not_retained');
    const expected = strings(get(get(retained, 'extension'), 'selection_ids')),
      selection = strings(get(extension, 'selection_ids'));
    if (!unique(selection) || selection.length !== expected.length || selection.some(id => !expected.includes(id))) fail('render_extension_selection_invalid');
    fail('host_scope_unsupported');
  }
  const entries = a(day, 'individual_entries');
  if (deps.operation !== 'local_weight_entry') {
    if (entries.length || get(day, 'daily_note').kind !== 'null') fail('host_scope_unsupported');
  } else {
    // Owning RenderIndividualEntry validation precedes the narrower weight admission.
    const entryIds = new Set<string>();
    for (const entry of entries) {
      validatePath(t(entry, 'relative_path'), s);
      small(t(entry, 'entry_id'), s);
      small(t(entry, 'title'), s, true);
      if (entryIds.has(t(entry, 'entry_id'))) fail('invalid_render_batch');
      entryIds.add(t(entry, 'entry_id'));
      if (fields(get(entry, 'frontmatter')).length > 256 || a(entry, 'body_lines').length > 4096) fail('render_limit_exceeded');
      const outputKeys = strings(get(entry, 'output_keys'));
      if (!outputKeys.length || !unique(outputKeys) || outputKeys.some(key => !accepted.has(key))) fail('render_presentation_mismatch');
      for (const field of fields(get(entry, 'frontmatter'))) {
        small(field.key, s);
        small(text(field.value), s, true);
      }
      for (const line of strings(get(entry, 'body_lines'))) small(line, s, true);
      const document = get(entry, 'document');
      if (document.kind !== 'null') {
        if (a(document, 'lines').length > 16384) fail('render_limit_exceeded');
        for (const line of strings(get(document, 'lines'))) small(line, s, true);
      }
    }
  }
  const docs = get(day, 'profile_documents'),
    supplied = strings(get(docs, 'semantic_output_keys')),
    has = ['markdown_body', 'csv_rows', 'json_root'].some(k => get(docs, k).kind !== 'null');
  if (has ? !unique(supplied) || supplied.length !== accepted.size || supplied.some(k => !accepted.has(k)) : supplied.length !== 0) fail('render_presentation_mismatch');
  const markdown = get(docs, 'markdown_body');
  if (markdown.kind !== 'null') {
    if (a(markdown, 'lines').length > 16384) fail('render_limit_exceeded');
    for (const line of strings(get(markdown, 'lines'))) small(line, s, true);
  }
  const csv = get(docs, 'csv_rows');
  if (csv.kind !== 'null') {
    if (list(csv).length > 100000) fail('render_limit_exceeded');
    for (const row of list(csv)) {
      if (![5, 6].includes(a(row, 'cells').length)) fail('invalid_render_batch');
      for (const cell of strings(get(row, 'cells'))) small(cell, s, true);
    }
  }
  const json = get(docs, 'json_root');
  if (json.kind !== 'null') await validateOrdered(json, deps);
  if (deps.operation === 'api_v1' && a(semantic, 'days').length >= 3) {
    const steps = t(get(accepted.get('steps')!, 'number'), 'decimal');
    if (markdown.kind !== 'null' || csv.kind !== 'null' || !matchesDefaultStepsApiDocument(day, json, steps)) fail('render_presentation_mismatch');
  }
  if (deps.operation === 'local_weight_entry') {
    if (entries.length > 1 || get(day, 'daily_note').kind !== 'null') fail('host_scope_unsupported');
    for (const entry of entries) {
      const outputKeys = strings(get(entry, 'output_keys'));
      const document = get(entry, 'document');
      if (outputKeys.length !== 1 || outputKeys[0] !== 'weight_kg' || n(entry, 'ordinal') !== 0 ||
          t(entry, 'title') !== 'Weight' || fields(get(entry, 'frontmatter')).length ||
          a(entry, 'body_lines').length || document.kind === 'null') fail('host_scope_unsupported');
      if (strings(get(document, 'lines')).some(line => /[\r\n]/u.test(line))) fail('host_scope_unsupported');
    }
  }
}
async function parse(bytes: Uint8Array, max: number, deps: AndroidFrozenV4RenderDependencies, code: Code): Promise<V> {
  const result = await deps.json.parse(bytes, {
    maximumBytes: max,
    yieldToHost: () => deps.ports.yieldToHost()
  });
  if (!result.ok) fail(code);
  return result.value;
}
function path(c: V, day: V, format: string, s: ExactScalarCodec): string {
  const p = get(c, 'paths'),
    folders = get(p, 'format_folders');
  let name = resolveTemplate(t(p, 'filename_template'), t(day, 'owner_date'));
  if (!name || name.includes('/')) fail('invalid_artifact_path');
  if (format === 'obsidian_bases' && strings(get(c, 'formats')).includes('markdown') && t(folders, format) === t(folders, 'markdown')) name += t(p, 'bases_suffix');
  name += '.' + {
    markdown: 'md',
    obsidian_bases: 'md',
    json: 'json',
    csv: 'csv'
  }[format];
  const result = [t(p, 'base_directory'), t(folders, format), resolveTemplate(t(p, 'folder_template'), t(day, 'owner_date')), name].filter(Boolean).join('/');
  validatePath(result, s);
  return result;
}
export async function createAndroidFrozenV4Renderer(configBytes: Uint8Array, owned: OwnedSemanticResult, deps: AndroidFrozenV4RenderDependencies): Promise<AndroidFrozenV4Renderer> {
  if (configBytes.byteLength > limits.config) fail('render_config_too_large');
  if (BigInt(owned.descriptor.byteCountDecimal) > BigInt(limits.semantic)) fail('semantic_result_too_large');
  let config: V;
  try {
    config = decodeConfig(await parse(new Uint8Array(configBytes), limits.config, deps, 'invalid_render_config'));
  } catch (error) {
    if (error instanceof ShapeFailure) fail('invalid_render_config');
    throw error;
  }
  const semantic = owned.value,
    categories = validateConfig(config, semantic, deps.scalars, deps.operation ?? 'local_overwrite');
  if (t(config, 'calendar_time_zone') !== owned.calendarTimeZone) fail('host_scope_unsupported');
  let next = 0,
    final = false,
    acceptedBytes = 0,
    terminal = false,
    disposed = false;
  let days = new Map<string, V>();
  let frontier: Promise<void> = Promise.resolve();
  const spools = new Set<SpoolHandle>(),
    hashes = new Set<Sha256Handle>();
  const cleanup = async () => {
    let first: unknown;
    for (const handle of [...hashes]) {
      try {
        await deps.ports.sha256.discard(handle);
        hashes.delete(handle);
      } catch (error) {
        first ??= error;
      }
    }
    for (const handle of [...spools]) {
      try {
        await deps.ports.spool.drop(handle);
        spools.delete(handle);
      } catch (error) {
        first ??= error;
      }
    }
    if (first !== undefined) throw first;
  };
  const check = (cancel: CancellationProbe) => {
    if (disposed || terminal) fail('render_session_terminal');
    if (cancel.isCancelled()) {
      terminal = true;
      fail('render_cancelled');
    }
  };
  const serialize = <T,>(op: () => Promise<T>): Promise<T> => {
    const task = frontier.then(op);
    frontier = task.then(() => {}, () => {});
    return task;
  };
  return {
    processBatch(bytes, cancellation) {
      const size = bytes.byteLength,
        ownedBytes = size <= limits.batch ? new Uint8Array(bytes) : new Uint8Array(0);
      return serialize(async () => {
        check(cancellation);
        if (size > limits.batch) fail('render_batch_too_large');
        let batch: V;
        try {
          batch = decodeBatch(await parse(ownedBytes, limits.batch, deps, 'invalid_render_batch'));
        } catch (error) {
          if (error instanceof ShapeFailure) fail('invalid_render_batch');
          throw error;
        }
        if (t(batch, 'schema') !== 'healthmd.render_input' || n(batch, 'render_input_version') !== n(config, 'render_input_version') || t(batch, 'session_id') !== t(config, 'session_id') || n(batch, 'batch_index') !== next || final || a(batch, 'days').length > 400) fail('render_sequence_invalid');
        const facts = a(batch, 'days').reduce((sum, d) => sum + a(d, 'metrics').length + a(d, 'extensions').length + (get(d, 'native_details').kind === 'null' ? 0 : a(get(d, 'native_details'), 'csv_rows').length + a(get(d, 'native_details'), 'markdown_blocks').length + a(get(d, 'native_details'), 'bases_frontmatter_blocks').length + [...a(get(d, 'native_details'), 'markdown_blocks'), ...a(get(d, 'native_details'), 'bases_frontmatter_blocks')].reduce((n, b) => n + a(b, 'lines').length, 0)), 0);
        if (facts > 4096 || acceptedBytes + size > limits.semantic) fail('render_limit_exceeded');
        const staged = new Map(days);
        for (const day of a(batch, 'days')) {
          await deps.ports.yieldToHost();
          check(cancellation);
          await validateDay(day, config, semantic, categories, deps);
          if (staged.has(t(day, 'owner_date'))) fail('render_sequence_invalid');
          staged.set(t(day, 'owner_date'), day);
        }
        if (staged.size > 10000) fail('render_limit_exceeded');
        days = staged;
        acceptedBytes += size;
        next++;
        final = b(batch, 'final_batch');
        const receipt = `{"next_batch_index":${next},"days_accepted":${a(batch, 'days').length},"facts_accepted":${facts},"final_batch":${final}}`;
        return {
          bytes: utf8(receipt, deps.scalars),
          nextBatchIndex: next,
          finalBatchAccepted: final
        };
      });
    },
    finish(cancellation) {
      return serialize(async () => {
        check(cancellation);
        if (!final || days.size !== a(semantic, 'days').length || a(semantic, 'days').some(d => !days.has(t(d, 'owner_date')))) fail('render_sequence_invalid');
        if (deps.operation === 'api_v1' && days.size === 0 &&
            t(a(get(config, 'api'), 'failed_date_details')[0]!, 'owner_date') !== t(get(config, 'api'), 'date_range_start')) fail('invalid_render_config');
        const artifacts: ShadowPlannedArtifact[] = [],
          exact = new Set<string>(),
          portable = new Set<string>();
        let total = 0;
        const add = async (fragments: Iterable<string>, resolvePath: () => string, mediaType: string, writeMode: 'overwrite' | 'append' | 'markdown_merge' | 'api_post') => {
          const itemLimit = writeMode === 'api_post' ? limits.total : limits.artifact;
          // Sealed local helpers retain only actual bytes. Reserve at most the remaining total;
          // still finish counting/formatting overflow so domain errors precede host quota errors.
          const maximum = writeMode === 'api_post' ? limits.total - total : itemLimit;
          // Render first, then validate path, exactly as the incumbent's plan builder.
          const hash = await deps.ports.sha256.create();
          hashes.add(hash);
          const spool = await deps.ports.spool.begin(writeMode === 'api_post' ? 'api_artifact' : 'artifact', String(maximum));
          spools.add(spool);
          let count = 0,
            oversized = false;
          for (const fragment of fragments) {
            // Fragment producers bound scalar/line sizes; split strings before UTF-8 encoding,
            // preserving surrogate pairs and limiting transient encoded output to one chunk.
            let at = 0;
            while (at < fragment.length) {
              let end = Math.min(at + 16384, fragment.length);
              if (end < fragment.length && fragment.charCodeAt(end - 1) >= 0xd800 && fragment.charCodeAt(end - 1) <= 0xdbff) end--;
              const chunk = utf8(fragment.slice(at, end), deps.scalars);
              at = end;
              if (count + chunk.length > itemLimit) oversized = true;
              if (!oversized && count + chunk.length <= maximum) {
                await deps.ports.spool.append(spool, String(count), chunk);
                await deps.ports.sha256.update(hash, chunk);
              }
              count += chunk.length;
              await deps.ports.yieldToHost();
            }
          }
          const relativePath = resolvePath();
          if (oversized) fail('artifact_too_large');
          if (artifacts.length >= 4096) fail('artifact_limit_exceeded');
          if (total + count > limits.total) fail('inline_output_too_large');
          const collision = renderPathCollisionKey(relativePath);
          if (collision === undefined) fail('invalid_artifact_path');
          if (exact.has(relativePath) || portable.has(collision)) fail('artifact_path_collision');
          exact.add(relativePath);
          portable.add(collision);
          const sha256 = await deps.ports.sha256.finish(hash);
          if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new Error('shadow host output is invalid');
          hashes.delete(hash);
          const identity = await deps.ports.sha256.create();
          hashes.add(identity);
          await deps.ports.sha256.update(identity, utf8('healthmd.artifact_id.v1\0', deps.scalars));
          for (const value of [t(config, 'request_id'), t(config, 'session_id'), profile, relativePath, mediaType, writeMode, sha256]) {
            const bytes = utf8(value, deps.scalars),
              length = new Uint8Array(8);
            let raw = BigInt(bytes.length);
            for (let i = 7; i >= 0; i--) {
              length[i] = Number(raw & 255n);
              raw >>= 8n;
            }
            await deps.ports.sha256.update(identity, length);
            await deps.ports.sha256.update(identity, bytes);
          }
          const artifactId = await deps.ports.sha256.finish(identity);
          if (!/^[a-f0-9]{64}$/u.test(artifactId)) throw new Error('shadow host output is invalid');
          hashes.delete(identity);
          const descriptor = {
            artifactId,
            relativePath,
            mediaType,
            writeMode,
            byteCountDecimal: String(count),
            sha256
          };
          await deps.ports.spool.seal(spool, descriptor);
          artifacts.push({
            descriptor,
            storage: spool
          });
          total += count;
        };
        try {
          for (const day of [...days.values()].sort((a, b) => deps.scalars.compareStrings(t(a, 'owner_date'), t(b, 'owner_date')))) {
            await deps.ports.yieldToHost();
            check(cancellation);
            for (const format of ['markdown', 'obsidian_bases', 'json', 'csv'].filter(f => strings(get(config, 'formats')).includes(f))) {
              await add(renderFragments(config, day, format, deps.scalars), () => path(config, day, format, deps.scalars), {
                markdown: 'text/markdown; charset=utf-8', obsidian_bases: 'text/markdown; charset=utf-8',
                json: 'application/json', csv: 'text/csv; charset=utf-8',
              }[format]!, deps.operation === 'local_append' ? 'append' : deps.operation === 'local_direct_update' && format === 'markdown' ? 'markdown_merge' : 'overwrite');
            }
            if (deps.operation === 'local_weight_entry') {
              for (const entry of a(day, 'individual_entries')) {
                const document = get(entry, 'document');
                const lines = strings(get(document, 'lines'));
                function* fragments(): Iterable<string> {
                  for (let index = 0; index < lines.length; index++) {
                    yield lines[index]!;
                    if (index < lines.length - 1) yield '\n';
                  }
                  if (b(document, 'trailing_newline')) yield '\n';
                }
                await add(fragments(), () => {
                  const relativePath = t(entry, 'relative_path');
                  validatePath(relativePath, deps.scalars);
                  return relativePath;
                }, 'text/markdown; charset=utf-8', 'overwrite');
              }
            }
          }
          if (deps.operation === 'api_v1') {
            const api = get(config, 'api'), failures = a(api, 'failed_date_details');
            const successfulDays = [...days.values()].sort((left, right) => deps.scalars.compareStrings(t(left, 'owner_date'), t(right, 'owner_date')));
            const day = successfulDays[0] ?? null;
            const batches: { config: V; days: readonly V[] }[] = [];
            if (successfulDays.length >= 2 || day !== null && failures.length) {
              // Helpers have completed. Coverage validation and greedy batching retain
              // their existing source frontier; there are no new cancellation probes.
              let outcomes: readonly ApiOutcome[];
              if (successfulDays.length >= 3) {
                outcomes = successfulDays.map(value => ({ date: t(value, 'owner_date'), day: value }));
                const start = validateOwnerDate(outcomes[0]!.date);
                if (t(api, 'date_range_start') !== outcomes[0]!.date || t(api, 'date_range_end') !== outcomes[outcomes.length - 1]!.date ||
                    outcomes.some((entry, index) => validateOwnerDate(entry.date) !== start + index)) fail('invalid_render_config');
              } else if (successfulDays.length === 2) {
                const firstDate = t(successfulDays[0]!, 'owner_date'), lastDate = t(successfulDays[1]!, 'owner_date');
                if (t(api, 'date_range_start') !== firstDate || t(api, 'date_range_end') !== lastDate) fail('invalid_render_config');
                const firstDay = validateOwnerDate(firstDate), lastDay = validateOwnerDate(lastDate);
                const failure = failures[0];
                if (failure === undefined) {
                  if (lastDay !== firstDay + 1) fail('invalid_render_config');
                  outcomes = successfulDays.map(value => ({ date: t(value, 'owner_date'), day: value }));
                } else {
                  const failureDate = t(failure, 'owner_date');
                  if (lastDay !== firstDay + 2 || validateOwnerDate(failureDate) !== firstDay + 1) fail('invalid_render_config');
                  outcomes = [
                    { date: firstDate, day: successfulDays[0]! },
                    { date: failureDate, day: null },
                    { date: lastDate, day: successfulDays[1]! },
                  ];
                }
              } else {
                const successDate = t(day!, 'owner_date'), failureDate = t(failures[0]!, 'owner_date');
                if (failures.length !== 1 || t(api, 'date_range_start') !== successDate ||
                    t(api, 'date_range_end') !== failureDate ||
                    validateOwnerDate(failureDate) !== validateOwnerDate(successDate) + 1) fail('invalid_render_config');
                outcomes = [{ date: successDate, day }, { date: failureDate, day: null }];
              }
              const target = BigInt((get(api, 'max_encoded_bytes') as Extract<V, { kind: 'number' }>).lexeme);
              let start = 0;
              while (start < outcomes.length) {
                let chosenEnd = start;
                for (let end = start + 1; end <= Math.min(outcomes.length, start + n(api, 'max_days_per_batch')); end++) {
                  const candidate = outcomes.slice(start, end);
                  const scoped = scopedApiConfig(config, candidate);
                  const candidateDays = candidate.flatMap(outcome => outcome.day === null ? [] : [outcome.day]);
                  const exceeds = await apiByteCount(scoped, candidateDays, deps) > target;
                  if (exceeds && end > start + 1) break;
                  chosenEnd = end;
                  if (exceeds) break;
                }
                const chosen = outcomes.slice(start, chosenEnd);
                batches.push({ config: scopedApiConfig(config, chosen), days: chosen.flatMap(outcome => outcome.day === null ? [] : [outcome.day]) });
                start = chosenEnd;
              }
            } else {
              // Preserve existing single-date/failure-only paths without speculative formatting.
              batches.push({ config, days: day === null ? [] : [day] });
            }
            for (const [index, batch] of batches.entries()) {
              // The incumbent never probes cancellation inside API batching/formatting.
              await add(renderApiDaysFragments(batch.config, batch.days, deps.scalars), () => {
                const value = `api/${t(config, 'request_id')}-${String(index).padStart(4, '0')}.json`;
                validatePath(value, deps.scalars);
                return value;
              }, 'application/json', 'api_post');
            }
          }
          terminal = true;
          return {
            header: {
              schema: 'healthmd.artifact_plan',
              artifactPlanVersion: 1,
              requestId: t(config, 'request_id'),
              sessionId: t(config, 'session_id'),
              profile,
              artifactCount: artifacts.length,
              totalByteCountDecimal: String(total)
            },
            artifacts
          } satisfies ShadowFinishedPlan;
        } catch (error) {
          try {
            await cleanup();
          } catch {/* Preserve the owning failure; dispose retries retained handles. */}
          throw error;
        }
      });
    },
    async dispose() {
      disposed = true;
      await frontier;
      await cleanup();
    }
  };
}
