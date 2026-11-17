import type { ExactScalarCodec } from '../encoding/types.js';
import { get, t, a, b, n, text, list, fields, strings, quote, scalarJson, object, str, type V } from './android-frozen-v4-model.js';
import { fail, utf8 } from './android-frozen-v4-errors.js';
const sorted = (values: readonly V[], key: string, s: ExactScalarCodec): V[] => [...values].sort((a, b) => n(a, 'ordinal') - n(b, 'ordinal') || s.compareStrings(t(a, key), t(b, key)));
function* frontmatter(c: V, day: V, bases: boolean, s: ExactScalarCodec): Generator<string> {
  yield '---\n';
  const fm = get(c, 'frontmatter');
  if (b(fm, 'include_date')) yield `${t(fm, 'date_key')}: ${t(day, 'owner_date')}\n`;
  if (b(fm, 'include_type')) yield `${t(fm, 'type_key')}: ${t(fm, 'type_value')}\n`;
  const custom = fields(get(c, 'custom_frontmatter'));
  for (const e of [...custom].sort((a, b) => s.compareStrings(a.key, b.key))) yield `${e.key}: ${text(e.value)}\n`;
  for (const key of strings(get(c, 'placeholder_frontmatter'))) if (!custom.some(e => e.key === key)) yield `${key}: \n`;
  if (bases) for (const field of sorted(a(day, 'bases_frontmatter_fields'), 'key', s)) yield `${t(field, 'key')}: ${t(field, 'value')}\n`;
  const disabled = strings(get(c, 'disabled_frontmatter_keys'));
  for (const metric of sorted(a(day, 'metrics'), 'output_key', s)) if (!disabled.includes(t(metric, 'output_key')) && !disabled.includes(t(metric, 'frontmatter_key'))) {
    const value = t(metric, 'display_value');
    yield t(metric, 'frontmatter_key') + (value.includes('\n') ? ':\n' : ': ');
    yield value;
    yield '\n';
  }
  if (bases) for (const block of sorted(a(day, 'bases_frontmatter_blocks'), 'key', s)) {
    yield `${t(block, 'key')}:\n`;
    for (const line of strings(get(block, 'lines'))) yield line + '\n';
  }
  yield bases ? '---\n' : '---\n\n';
}
const emojis: Record<string, string> = {
  sleep: '😴 ',
  activity: '🏃 ',
  heart: '❤️ ',
  vitals: '🩺 ',
  body: '📏 ',
  nutrition: '🍎 ',
  mindfulness: '🧘 ',
  mobility: '🚶 ',
  hearing: '👂 ',
  workouts: '💪 ',
  medications: '💊 '
};
function* metricLine(c: V, m: V): Generator<string> {
  yield `${t(get(c, 'markdown'), 'bullet')} **${t(m, 'label')}:** `;
  yield t(m, 'display_value');
  if (t(m, 'unit')) yield ' ' + t(m, 'unit');
  yield '\n';
}
function* standard(c: V, day: V, s: ExactScalarCodec): Generator<string> {
  yield `# Health Data — ${t(day, 'title')}\n`;
  const md = get(c, 'markdown'),
    metrics = sorted(a(day, 'metrics'), 'output_key', s);
  if (b(md, 'include_summary') && metrics.length) yield `\n${metrics.length} metrics recorded.\n`;
  if (b(c, 'group_by_category')) {
    const groups = new Map<string, V[]>();
    for (const m of metrics) {
      const key = t(m, 'category_id');
      const list = groups.get(key) ?? [];
      list.push(m);
      groups.set(key, list);
    }
    for (const [key, items] of [...groups].sort((a, b) => n(a[1][0]!, 'ordinal') - n(b[1][0]!, 'ordinal') || s.compareStrings(a[0], b[0]))) {
      yield `\n${'#'.repeat(n(md, 'section_header_level'))} ${b(md, 'use_emoji') ? emojis[key] ?? '' : ''}${t(items[0]!, 'category_label')}\n`;
      for (const m of items) yield* metricLine(c, m);
    }
  } else {
    yield `\n${'#'.repeat(n(md, 'section_header_level'))} Metrics\n`;
    for (const m of metrics) yield* metricLine(c, m);
  }
}
function* markdown(c: V, day: V, s: ExactScalarCodec): Generator<string> {
  if (b(c, 'include_metadata')) yield* frontmatter(c, day, false, s);
  const document = get(get(day, 'profile_documents'), 'markdown_body');
  if (document.kind !== 'null') {
    const lines = strings(get(document, 'lines'));
    for (const [i, line] of lines.entries()) {
      if (i) yield '\n';
      yield line;
    }
    if (b(document, 'trailing_newline')) yield '\n';
    return;
  }
  const template = get(get(c, 'markdown'), 'custom_template');
  if (template.kind === 'null') {
    yield* standard(c, day, s);
    return;
  }
  let raw = text(template);
  if (utf8(raw, s).length > 65536) fail('invalid_render_config');
  const metrics = sorted(a(day, 'metrics'), 'output_key', s),
    categories = new Set(metrics.map(m => t(m, 'category_id')));
  for (const category of ['sleep', 'activity', 'heart', 'vitals', 'body', 'nutrition', 'mindfulness', 'mobility', 'hearing', 'workouts', 'reproductive_health', 'cycling', 'vitamins', 'minerals', 'symptoms', 'medications', 'other']) {
    const open = '{{#' + category + '}}',
      close = '{{/' + category + '}}';
    let start;
    while ((start = raw.indexOf(open)) !== -1) {
      const contentStart = start + open.length,
        end = raw.indexOf(close, contentStart);
      if (end === -1) fail('invalid_render_config');
      raw = raw.slice(0, start) + (categories.has(category) ? raw.slice(contentStart, end) : '') + raw.slice(end + close.length);
    }
  }
  // Date/summary replacement precedes metrics replacement in the frozen renderer.
  raw = raw.split('{{date}}').join(t(day, 'owner_date')).split('{{summary}}').join('');
  function* allMetrics(): Generator<string> {
    for (const [index, piece] of raw.split('{{metrics}}').entries()) {
      if (index) yield* standard(c, day, s);
      yield piece;
    }
  }
  let stream: Iterable<string> = allMetrics();
  // The incumbent replaces category tokens sequentially, including tokens inside
  // previously inserted metric prose. Each stage retains only a token-size suffix.
  for (const category of [...categories].sort(s.compareStrings)) {
    function* categoryLines(): Generator<string> {
      const chosen = metrics.filter(m => t(m, 'category_id') === category);
      for (const [index, m] of chosen.entries()) {
        if (index) yield '\n';
        yield `- **${t(m, 'label')}:** ${t(m, 'display_value')} ${t(m, 'unit')}`.replace(/[\u0009-\u000d \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/u, '');
      }
    }
    stream = replaceFragments(stream, '{{' + category + '_metrics}}', categoryLines);
  }
  yield* stream;
}
function* replaceFragments(input: Iterable<string>, needle: string, replacement: () => Iterable<string>): Generator<string> {
  let pending = '';
  for (const fragment of input) {
    pending += fragment;
    let index: number;
    while ((index = pending.indexOf(needle)) !== -1) {
      yield pending.slice(0, index);
      yield* replacement();
      pending = pending.slice(index + needle.length);
    }
    let end = Math.max(0, pending.length - needle.length + 1);
    if (end > 0 && pending.charCodeAt(end - 1) >= 0xd800 && pending.charCodeAt(end - 1) <= 0xdbff) end--;
    if (end) {
      yield pending.slice(0, end);
      pending = pending.slice(end);
    }
  }
  yield pending;
}
function* pretty(value: V, s: ExactScalarCodec, level = 0, ordered = false): Generator<string> {
  if (ordered) {
    const type = t(value, 'value_type');
    if (type === 'null') {
      yield 'null';
      return;
    }
    if (type === 'boolean') {
      yield b(value, 'value') ? 'true' : 'false';
      return;
    }
    if (type === 'number') {
      yield t(value, 'decimal');
      return;
    }
    if (type === 'string') {
      yield quote(t(value, 'value'));
      return;
    }
    if (type === 'array') {
      const items = a(value, 'items');
      if (!items.length) {
        yield '[]';
        return;
      }
      yield '[\n';
      for (const [i, item] of items.entries()) {
        yield '    '.repeat(level + 1);
        yield* pretty(item, s, level + 1, true);
        yield (i + 1 < items.length ? ',' : '') + '\n';
      }
      yield '    '.repeat(level) + ']';
      return;
    }
    const entries = a(value, 'entries');
    if (!entries.length) {
      yield '{}';
      return;
    }
    yield '{\n';
    for (const [i, entry] of entries.entries()) {
      yield '    '.repeat(level + 1) + quote(t(entry, 'key')) + ': ';
      yield* pretty(get(entry, 'value'), s, level + 1, true);
      yield (i + 1 < entries.length ? ',' : '') + '\n';
    }
    yield '    '.repeat(level) + '}';
    return;
  }
  if (value.kind === 'array') {
    if (!value.items.length) {
      yield '[]';
      return;
    }
    yield '[\n';
    for (const [i, item] of value.items.entries()) {
      yield '    '.repeat(level + 1);
      yield* pretty(item, s, level + 1);
      yield (i + 1 < value.items.length ? ',' : '') + '\n';
    }
    yield '    '.repeat(level) + ']';
  } else if (value.kind === 'object') {
    const entries = [...new Map(value.entries.map(e => [e.key, e.value]))].sort((a, b) => s.compareStrings(a[0], b[0]));
    if (!entries.length) {
      yield '{}';
      return;
    }
    yield '{\n';
    for (const [i, [key, v]] of entries.entries()) {
      yield '    '.repeat(level + 1) + quote(key) + ': ';
      yield* pretty(v, s, level + 1);
      yield (i + 1 < entries.length ? ',' : '') + '\n';
    }
    yield '    '.repeat(level) + '}';
  } else yield scalarJson(value, s);
}
function insert(value: V, path: readonly string[], item: V): V {
  if (value.kind !== 'object' || !path.length) fail('render_presentation_mismatch');
  const key = path[0]!,
    old = value.entries.find(e => e.key === key)?.value;
  if (path.length === 1) {
    if (old !== undefined) fail('render_presentation_mismatch');
    return object([...value.entries, {
      key,
      value: item
    }]);
  }
  const child = insert(old ?? object([]), path.slice(1), item);
  return object([...value.entries.filter(e => e.key !== key), {
    key,
    value: child
  }]);
}
function* json(c: V, day: V, s: ExactScalarCodec): Generator<string> {
  const root = get(get(day, 'profile_documents'), 'json_root');
  if (root.kind !== 'null') {
    yield* pretty(root, s, 0, true);
    return;
  }
  yield* prettyEntries(publicJsonEntries(c, day, s), s);
}
function publicJsonEntries(c: V, day: V, s: ExactScalarCodec): { key: string; value: V }[] {
  const entries: {
    key: string;
    value: V;
  }[] = [{
    key: 'date',
    value: str(t(day, 'owner_date'))
  }, {
    key: 'type',
    value: str('health-data')
  }, {
    key: 'units',
    value: str(t(c, 'unit_system'))
  }];
  const groups = new Map<string, {
    ordinal: number;
    value: V;
  }>();
  for (const m of sorted(a(day, 'metrics'), 'output_key', s)) {
    const path = strings(get(m, 'json_path')),
      top = path[0]!,
      old = groups.get(top);
    if (old) {
      if (path.length === 1) fail('render_presentation_mismatch');
      old.value = insert(old.value, path.slice(1), get(m, 'public_value'));
    } else groups.set(top, {
      ordinal: n(m, 'ordinal'),
      value: path.length === 1 ? get(m, 'public_value') : insert(object([]), path.slice(1), get(m, 'public_value'))
    });
  }
  for (const [key, item] of [...groups].sort((a, b) => a[1].ordinal - b[1].ordinal || s.compareStrings(a[0], b[0]))) entries.push({
    key,
    value: item.value
  });
  return entries;
}
function* prettyEntries(entries: readonly { key: string; value: V; ordered?: boolean }[], s: ExactScalarCodec): Generator<string> {
  yield '{\n';
  for (const [i, entry] of entries.entries()) {
    yield '    ' + quote(entry.key) + ': ';
    yield* pretty(entry.value, s, 1, entry.ordered ?? false);
    yield (i + 1 < entries.length ? ',' : '') + '\n';
  }
  yield '}';
}
const csvField = (value: string): string => /[,"\r\n]/u.test(value) ? '"' + value.split('"').join('""') + '"' : value;
function* csv(day: V, s: ExactScalarCodec): Generator<string> {
  yield 'Date,Category,Metric,Value,Unit,Timestamp\n';
  const rows = get(get(day, 'profile_documents'), 'csv_rows');
  if (rows.kind !== 'null') {
    for (const row of list(rows)) {
      for (const [i, cell] of strings(get(row, 'cells')).entries()) {
        if (i) yield ',';
        yield csvField(cell);
      }
      yield '\n';
    }
    return;
  }
  for (const m of sorted(a(day, 'metrics'), 'output_key', s)) {
    const timestamp = get(m, 'timestamp');
    const values = [t(day, 'owner_date'), t(m, 'category_label'), t(m, 'label'), t(m, 'display_value'), t(m, 'unit'), timestamp.kind === 'null' ? '' : text(timestamp)];
    for (const [i, cell] of values.entries()) {
      if (i) yield ',';
      yield csvField(cell);
    }
    yield '\n';
  }
}
export function* renderFragments(c: V, day: V, format: string, s: ExactScalarCodec): Generator<string> {
  if (format === 'markdown') yield* markdown(c, day, s);else if (format === 'obsidian_bases') yield* frontmatter(c, day, true, s);else if (format === 'json') yield* json(c, day, s);else yield* csv(day, s);
}

/** Rust frozen-v4 API record grammar; supplied ordered documents retain their exact decimals. */
function* apiRecord(c: V, day: V, s: ExactScalarCodec): Generator<string> {
  const omitted = new Set(['schema', 'schema_version', 'time_context', 'unit_system', 'units']);
  const root = get(get(day, 'profile_documents'), 'json_root');
  const entries: { key: string; value: V; ordered?: boolean }[] = root.kind !== 'null' && t(root, 'value_type') === 'object'
    ? a(root, 'entries').filter(entry => !omitted.has(t(entry, 'key')))
      .map(entry => ({ key: t(entry, 'key'), value: get(entry, 'value'), ordered: true }))
    : publicJsonEntries(c, day, s).filter(entry => !omitted.has(entry.key));
  const units = sorted(a(day, 'metrics'), 'output_key', s).filter(metric => t(metric, 'unit') !== '')
    .map(metric => ({ key: t(metric, 'output_key'), value: str(t(metric, 'unit')) }))
    .sort((left, right) => s.compareStrings(left.key, right.key));
  entries.push(
    { key: 'schema', value: str('healthmd.health_data') },
    { key: 'schema_version', value: { kind: 'number', lexeme: '4' } },
    { key: 'time_context', value: object([
      { key: 'calendar_timezone', value: str(t(c, 'calendar_time_zone')) },
      { key: 'timestamp_timezone', value: str('UTC') },
    ]) },
    { key: 'unit_system', value: str('metric') },
    { key: 'units', value: object(units) },
  );
  yield* prettyEntries(entries, s);
}
function* indented(input: Iterable<string>, spaces: number, first: boolean): Generator<string> {
  const indentation = ' '.repeat(spaces);
  if (first) yield indentation;
  for (const fragment of input) yield fragment.replace(/\n/g, '\n' + indentation);
}

/** Retained one-day entry point; the shared envelope writer preserves its exact bytes. */
export function* renderApiFragments(c: V, day: V | null, s: ExactScalarCodec): Generator<string> {
  yield* renderApiDaysFragments(c, day === null ? [] : [day], s);
}

/** Frozen API-v1 bytes; admission, batching, destinations and credentials are external. */
export function* renderApiDaysFragments(c: V, days: readonly V[], s: ExactScalarCodec): Generator<string> {
  const api = get(c, 'api');
  yield '{\n';
  for (const [key, value] of [
    ['schema', quote('healthmd.api_export')], ['schema_version', '1'],
    ['daily_record_schema', quote('healthmd.health_data')], ['daily_record_schema_version', '4'],
    ['exported_at', quote(t(api, 'exported_at'))], ['source', quote('android')],
  ]) yield '    ' + quote(key!) + ': ' + value + ',\n';
  yield '    "date_range": ';
  yield* indented(prettyEntries([
    { key: 'start', value: str(t(api, 'date_range_start')) },
    { key: 'end', value: str(t(api, 'date_range_end')) },
  ], s), 4, false);
  if (days.length === 0) {
    // Failure-only has no semantic/native record and no invented local JSON helper.
    yield ',\n    "record_count": 0,\n    "records": [],\n    "failed_date_details": ';
  } else {
    yield ',\n    "record_count": ' + String(days.length) + ',\n    "records": [\n';
    for (const [index, day] of days.entries()) {
      if (index) yield ',\n';
      yield* indented(apiRecord(c, day, s), 8, true);
    }
    yield '\n    ],\n    "failed_date_details": ';
  }
  const failures = a(api, 'failed_date_details');
  if (!failures.length) yield '[]';
  else {
    yield '[\n';
    for (const [index, failure] of failures.entries()) {
      const entries = [{ key: 'date', value: str(t(failure, 'timestamp')) }, { key: 'reason', value: str(t(failure, 'reason')) }];
      const details = get(failure, 'error_details');
      if (details.kind !== 'null' && /[^\u0009-\u000d \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u.test(text(details))) {
        entries.push({ key: 'errorDetails', value: details });
      }
      yield* indented(prettyEntries(entries, s), 8, true);
      yield (index + 1 < failures.length ? ',' : '') + '\n';
    }
    yield '    ]';
  }
  yield '\n}';
}
