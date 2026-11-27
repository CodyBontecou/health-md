import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [mode, crate, ...extra] = process.argv.slice(2);
if (!['--write', '--check'].includes(mode) || !crate || extra.length !== 0) {
  throw Error('Usage: generate-desktop-calendar-zones.mjs --write|--check <chrono-tz-0.10.4 crate directory>');
}

const lock = readFileSync(new URL('../../../apps/cli/Cargo.lock', import.meta.url), 'utf8');
const mobileLock = readFileSync(new URL('../../healthmd-core-rust/Cargo.lock', import.meta.url), 'utf8');
const lockedZoneVersion = /^name = "chrono-tz"\nversion = "0\.10\.4"$/mu;
if (!/^name = "chrono"\nversion = "0\.4\.45"$/mu.test(lock) ||
    !lockedZoneVersion.test(lock) || !lockedZoneVersion.test(mobileLock)) {
  throw Error('A Rust calendar dependency changed. Review the projection and regenerate its data.');
}
const source = readFileSync(join(crate, 'src/prebuilt/timezones.rs'));
const digest = createHash('sha256').update(source).digest('hex');
if (digest !== '7d91787728ab990bf57334e3f9502d3ba0f744bd431608732f3fa48176b4ca72') {
  throw Error('Unexpected locked chrono-tz transition source');
}
const [namesSource, spansSource] = source.toString('utf8').split('fn timespans(&self) -> FixedTimespanSet');
const names = new Map([...namesSource.matchAll(/Tz::(\w+) => "([^"]+)",/gu)].map(([, id, name]) => [id, name]));
const spans = [...spansSource.matchAll(/Tz::(\w+) => \{\s*const REST: &\[\(i64, FixedTimespan\)\] = &\[([\s\S]*?)\];\s*FixedTimespanSet \{\s*first: FixedTimespan \{\s*utc_offset: (-?\d+),\s*dst_offset: (-?\d+),/gu)];
if (names.size !== spans.length || names.size === 0) throw Error('Missing locked zone spans');

const tables = [];
const tableIds = new Map();
const zones = new Map();
for (const [, id, rest, standard, daylight] of spans) {
  const name = names.get(id);
  if (!name || name.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\/-]*$/u.test(name) || zones.has(name)) {
    throw Error('Unrecognized or duplicate locked zone');
  }
  const table = [Number(standard) + Number(daylight)];
  let previous = -Infinity;
  for (const row of rest.trim().split('\n').filter(Boolean)) {
    const match = /^\s*\((-?\d+), FixedTimespan \{ utc_offset: (-?\d+), dst_offset: (-?\d+), name: (?:None|Some\("[^"]*"\)) \}\),\s*$/u.exec(row);
    if (!match) throw Error('Unrecognized locked transition');
    const second = Number(match[1]);
    const offset = Number(match[2]) + Number(match[3]);
    if (!Number.isSafeInteger(second) || second <= previous || Math.abs(offset) >= 86400) {
      throw Error('Invalid locked UTC offset transition');
    }
    previous = second;
    if (offset !== table.at(-1)) table.push(second, offset);
  }
  const serialized = JSON.stringify(table);
  let tableId = tableIds.get(serialized);
  if (tableId === undefined) {
    tableId = tables.length;
    tables.push(serialized);
    tableIds.set(serialized, tableId);
  }
  zones.set(name, tableId);
}
const header = '// Mechanical projection of IANA tzdb 2025b in chrono-tz 0.10.4.\n'
  + '// Source SHA-256: ' + digest + '\n'
  + '// Regenerate with scripts/generate-desktop-calendar-zones.mjs.\n';
const outputs = {
  'desktop-calendar-zones.ts': 'export const calendarOffsetTables: readonly (readonly number[])[] = [\n'
    + tables.map(table => '  ' + table + ',\n').join('') + '];\n',
  'calendar-zone-table-ids.ts': 'export const calendarZoneTableIds: readonly (readonly [string, number])[] = [\n'
    + [...zones.keys()].sort().map(name => '  ' + JSON.stringify([name, zones.get(name)]) + ',\n').join('') + '];\n',
};
for (const [file, body] of Object.entries(outputs)) {
  const output = new URL('../src/generated/' + file, import.meta.url);
  const generated = header + body;
  if (mode === '--write') writeFileSync(output, generated);
  else if (readFileSync(output, 'utf8') !== generated) throw Error('Locked timezone data drift: ' + file);
}
console.log(`${zones.size} zone names use ${tables.length} distinct offset timelines`);
