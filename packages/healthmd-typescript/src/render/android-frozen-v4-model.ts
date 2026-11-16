import type { JsonValue, ExactScalarCodec } from '../encoding/types.js';
export type V = JsonValue;
export const nil: V = {
  kind: 'null'
};
export const array = (items: readonly V[]): V => ({
  kind: 'array',
  items
});
export const object = (entries: readonly {
  key: string;
  value: V;
}[]): V => ({
  kind: 'object',
  entries
});
export const str = (value: string): V => ({
  kind: 'string',
  value
});
export class ShapeFailure extends Error {}
const bad = (): never => {
  throw new ShapeFailure();
};
export const text = (v: V): string => v.kind === 'string' ? v.value : bad();
export const list = (v: V): readonly V[] => v.kind === 'array' ? v.items : bad();
export const fields = (v: V): readonly {
  key: string;
  value: V;
}[] => v.kind === 'object' ? v.entries : bad();
export const get = (v: V, k: string): V => fields(v).find(e => e.key === k)?.value ?? nil;
export const t = (v: V, k: string): string => text(get(v, k));
export const a = (v: V, k: string): readonly V[] => list(get(v, k));
export const bool = (v: V): boolean => v.kind === 'boolean' ? v.value : bad();
export const b = (v: V, k: string): boolean => bool(get(v, k));
export const n = (v: V, k: string): number => {
  const x = get(v, k);
  return x.kind === 'number' ? Number(x.lexeme) : bad();
};
export const strings = (v: V): string[] => list(v).map(text);
type S = (v: V) => V;
const string: S = v => {
  text(v);
  return v;
};
const boolean: S = v => {
  bool(v);
  return v;
};
const value: S = v => v;
const uint = (max: bigint): S => v => {
  if (v.kind !== 'number' || !/^(0|[1-9][0-9]*)$/.test(v.lexeme) || BigInt(v.lexeme) > max) bad();
  return v;
};
const u32 = uint(0xffff_ffffn),
  u8 = uint(255n),
  u64 = uint(0xffff_ffff_ffff_ffffn);
const seq = (s: S): S => v => array(list(v).map(s));
const option = (s: S): S => v => v.kind === 'null' ? v : s(v);
interface Field {
  readonly schema: S;
  readonly fallback?: V;
}
const opt = (s: S): Field => ({
  schema: option(s),
  fallback: nil
});
const def = (s: S, fallback: V): Field => ({
  schema: s,
  fallback
});
const struct = (shape: Record<string, S | Field>): S => v => {
  const source = new Map<string, V>();
  for (const e of fields(v)) {
    if (!Object.hasOwn(shape, e.key) || source.has(e.key)) bad();
    source.set(e.key, e.value);
  }
  return object(Object.entries(shape).map(([key, spec]) => {
    const schema = typeof spec === 'function' ? spec : spec.schema;
    let item = source.get(key);
    if (item === undefined) {
      if (typeof spec === 'function') return bad();
      if (spec.fallback === undefined) return bad();
      return {
        key,
        value: spec.fallback
      };
    }
    return {
      key,
      value: schema(item)
    };
  }));
};
const enumeration = (...values: string[]): S => v => values.includes(text(v)) ? v : bad();
const map = (s: S): S => v => {
  const result = new Map<string, V>();
  for (const e of fields(v)) result.set(e.key, s(e.value));
  return object([...result].map(([key, value]) => ({
    key,
    value
  })));
};
const stringList = seq(string);
const line = struct({
  lines: stringList,
  trailing_newline: boolean
});
const csv = struct({
  date: string,
  category: string,
  metric: string,
  value: string,
  unit: string,
  timestamp: string,
  ordinal: u32
});
const block = struct({
  heading: string,
  lines: stringList,
  ordinal: u32
});
const baseField = struct({
  key: string,
  value: string,
  ordinal: u32
});
const baseBlock = struct({
  key: string,
  lines: stringList,
  ordinal: u32
});
const attachment = struct({
  relative_path: string,
  media_type: string,
  bytes_base64: string,
  ordinal: u32
});
const ordered: S = v => {
  const type = text(get(v, 'value_type'));
  const shape: Record<string, S> = {
    value_type: enumeration(type)
  };
  if (type === 'boolean') shape.value = boolean;else if (type === 'number') shape.decimal = string;else if (type === 'string') shape.value = string;else if (type === 'array') shape.items = seq(ordered);else if (type === 'object') shape.entries = seq(struct({
    key: string,
    value: ordered
  }));else if (type !== 'null') bad();
  return struct(shape)(v);
};
const extension = struct({
  retention_token: string,
  selection_ids: stringList,
  ordinal: u32,
  json_field: opt(string),
  json_value: opt(value),
  csv_rows: seq(csv),
  markdown_blocks: seq(block),
  attachments: seq(attachment)
});
const metric = struct({
  output_key: string,
  category_id: string,
  category_label: string,
  label: string,
  frontmatter_key: string,
  json_path: stringList,
  public_value: value,
  display_value: string,
  unit: string,
  human_presentation: {
    schema: struct({
      display_value: string,
      unit: string
    }),
    fallback: nil
  },
  timestamp: opt(string),
  ordinal: u32
});
const entry = struct({
  entry_id: string,
  output_keys: stringList,
  relative_path: string,
  title: string,
  frontmatter: map(string),
  body_lines: stringList,
  ordinal: u32,
  document: opt(line)
});
const note = struct({
  relative_path: string,
  output_keys: stringList,
  include_frontmatter: boolean,
  include_markdown: boolean,
  document: opt(line)
});
const documents = struct({
  semantic_output_keys: stringList,
  markdown_body: opt(line),
  csv_rows: opt(seq(struct({
    cells: stringList
  }))),
  json_root: opt(ordered)
});
const emptyDocuments = object([{
  key: 'semantic_output_keys',
  value: array([])
}, {
  key: 'markdown_body',
  value: nil
}, {
  key: 'csv_rows',
  value: nil
}, {
  key: 'json_root',
  value: nil
}]);
const day = struct({
  owner_date: string,
  title: string,
  archive_diagnostics: opt(struct({
    capture_status: string,
    record_count: u64,
    query_failure_count: u64,
    integrity_warning_count: u64,
    record_schema: opt(string),
    record_schema_version: opt(u32)
  })),
  bases_frontmatter_fields: seq(baseField),
  bases_frontmatter_blocks: seq(baseBlock),
  native_details: {
    schema: struct({
      output_keys: stringList,
      csv_rows: seq(csv),
      markdown_blocks: seq(block),
      bases_frontmatter_blocks: seq(baseBlock)
    }),
    fallback: nil
  },
  metrics: seq(metric),
  extensions: seq(extension),
  individual_entries: seq(entry),
  daily_note: opt(note),
  profile_documents: def(documents, emptyDocuments)
});
export const decodeBatch = struct({
  schema: string,
  render_input_version: u32,
  session_id: string,
  batch_index: u32,
  final_batch: boolean,
  days: seq(day)
});
const api = struct({
  enabled: boolean,
  envelope_version: u32,
  exported_at: string,
  source: string,
  date_range_start: string,
  date_range_end: string,
  failed_date_details: seq(struct({
    owner_date: string,
    timestamp: string,
    reason: string,
    error_details: opt(string)
  })),
  external_record_schema: opt(string),
  external_record_schema_version: opt(u32),
  external_records: seq(struct({
    owner_date: string,
    value
  })),
  max_days_per_batch: u32,
  max_encoded_bytes: u64
});
const rollups = struct({
  generated_at: string,
  metrics: map(struct({
    key: string,
    canonical_key: string,
    display_name: string,
    category: string,
    unit: string,
    notes: opt(string),
    statistic_order: stringList
  }))
});
export const decodeConfig = struct({
  schema: string,
  render_input_version: u32,
  artifact_plan_version: u32,
  canonical_model_version: u32,
  registry_version: u32,
  registry_sha256: string,
  profile_revision: u32,
  render_profile_revision: u32,
  request_id: string,
  session_id: string,
  profile: enumeration('apple_health_data_v7', 'apple_health_data_v8', 'android_frozen_v4', 'android_analytical_v5', 'apple_health_data_v11', 'android_sleep_v6'),
  calendar_time_zone: string,
  locale: string,
  formats: seq(enumeration('markdown', 'obsidian_bases', 'json', 'csv')),
  unit_system: enumeration('metric', 'imperial'),
  include_metadata: boolean,
  group_by_category: boolean,
  include_platform_extensions: boolean,
  raw_capture_status: string,
  write_mode: enumeration('overwrite', 'append', 'update'),
  markdown: struct({
    use_emoji: boolean,
    section_header_level: u8,
    bullet: string,
    include_summary: boolean,
    custom_template: opt(string)
  }),
  frontmatter: struct({
    include_date: boolean,
    date_key: string,
    include_type: boolean,
    type_key: string,
    type_value: string
  }),
  custom_frontmatter: map(string),
  placeholder_frontmatter: stringList,
  disabled_frontmatter_keys: stringList,
  paths: struct({
    base_directory: string,
    filename_template: string,
    folder_template: string,
    format_folders: struct({
      markdown: string,
      obsidian_bases: string,
      json: string,
      csv: string
    }),
    rollup_directory: string,
    bases_suffix: string
  }),
  rollups: opt(rollups),
  api: opt(api)
});
export function scalarJson(v: V, s: ExactScalarCodec): string {
  if (v.kind === 'null') return 'null';
  if (v.kind === 'boolean') return v.value ? 'true' : 'false';
  if (v.kind === 'number') {
    const x = s.parseSerdeNumber(v.lexeme);
    const out = x && s.formatSerdeNumber(x);
    if (out !== undefined) return out;
    bad();
  }
  if (v.kind === 'string') return quote(v.value);
  return bad();
}
export function quote(value: string): string {
  let out = '"';
  for (const c of value) {
    const cp = c.codePointAt(0)!;
    if (c === '"' || c === '\\') out += '\\' + c;else if (cp === 8) out += '\\b';else if (cp === 9) out += '\\t';else if (cp === 10) out += '\\n';else if (cp === 12) out += '\\f';else if (cp === 13) out += '\\r';else if (cp < 32) out += '\\u' + cp.toString(16).padStart(4, '0');else out += c;
  }
  return out + '"';
}
