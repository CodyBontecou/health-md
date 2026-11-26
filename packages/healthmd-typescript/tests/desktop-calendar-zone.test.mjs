import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopCalendarDateAtSecond } from '../dist/desktop/internal/desktop-calendar-zone.js';

const project = (iso, zone) => desktopCalendarDateAtSecond(BigInt(Date.parse(iso) / 1000), zone);

test('desktop calendar uses the locked local day before and after an offset change', () => {
  assert.equal(project('1985-12-31T18:29:59Z', 'Asia/Kathmandu'), '1985-12-31');
  assert.equal(project('1985-12-31T18:30:00Z', 'Asia/Kathmandu'), '1986-01-01');
  assert.equal(project('2011-12-30T09:59:59Z', 'Pacific/Apia'), '2011-12-29');
  assert.equal(project('2011-12-30T10:00:00Z', 'Pacific/Apia'), '2011-12-31');
  assert.equal(project('2026-03-09T03:59:59Z', 'America/New_York'), '2026-03-08');
  assert.equal(project('2026-03-09T04:00:00Z', 'America/New_York'), '2026-03-09');
});

test('desktop calendar preserves the native transition tail and exact zone identifiers', () => {
  assert.equal(project('2110-07-01T04:30:00Z', 'America/New_York'), '2110-06-30');
  assert.equal(project('2110-07-01T04:30:00Z', 'US/Eastern'), '2110-06-30');
  assert.equal(project('2110-07-01T04:30:00Z', 'america/new_york'), undefined);
  assert.equal(project('2110-07-01T04:30:00Z', '__proto__'), undefined);
});

test('desktop calendar enforces the native range and signed year spelling', () => {
  assert.equal(project('-000001-01-01T00:00:00Z', 'UTC'), '-0001-01-01');
  assert.equal(project('0000-01-01T00:00:00Z', 'UTC'), '0000-01-01');
  assert.equal(project('+010000-01-01T00:00:00Z', 'UTC'), '+10000-01-01');
  assert.equal(desktopCalendarDateAtSecond(-8_334_601_228_800n, 'UTC'), '-262143-01-01');
  assert.equal(desktopCalendarDateAtSecond(8_210_266_876_799n, 'UTC'), '+262142-12-31');
  assert.equal(desktopCalendarDateAtSecond(-8_334_601_228_801n, 'UTC'), undefined);
  assert.equal(desktopCalendarDateAtSecond(8_210_266_876_800n, 'UTC'), undefined);
});
