import type { AgentDataDate, AgentDataInstant } from './agent-data-time.types.js';

/* Source-adapted parsing rules from Chrono 0.4.45 format/parse.rs,
 * format/scan.rs and naive/date/mod.rs. Selected MIT license:
 * Copyright (c) 2014, Kang Seonghoon.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

const MIN_YEAR = -262143, MAX_YEAR = 262142;
const leap = (year: number): boolean => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const lengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
function floor(a: bigint, b: bigint): bigint { const q = a / b; return a % b < 0n ? q - 1n : q; }
function yearDays(year: number): bigint {
  const y = BigInt(year);
  return 365n * y + floor(y + 3n, 4n) - floor(y + 99n, 100n) + floor(y + 399n, 400n) - 719528n;
}
const MIN_SECONDS = yearDays(MIN_YEAR) * 86400n;
const MAX_SECONDS = yearDays(MAX_YEAR + 1) * 86400n - 1n;
function canonicalYear(year: number): string {
  return year < 0 ? '-' + String(-year).padStart(4, '0') : year > 9999 ? '+' + String(year) : String(year).padStart(4, '0');
}
function civil(year: number, month: number, day: number): AgentDataDate | undefined {
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > lengths[month - 1]! + (month === 2 && leap(year) ? 1 : 0)) return undefined;
  let ordinal = day - 1;
  for (let m = 1; m < month; m++) ordinal += lengths[m - 1]! + (m === 2 && leap(year) ? 1 : 0);
  return { days: yearDays(year) + BigInt(ordinal), text: `${canonicalYear(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}
// Rust char::is_whitespace, deliberately not ECMAScript trim (which includes BOM).
function whitespace(c: number): boolean {
  return (c >= 9 && c <= 13) || c === 32 || c === 0x85 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
}
function validScalars(s: string): boolean {
  for (const c of s) { const cp = c.codePointAt(0)!; if (cp >= 0xd800 && cp <= 0xdfff) return false; }
  return true;
}
class Scan {
  at = 0;
  constructor(readonly s: string) {}
  space(): void { while (this.at < this.s.length && whitespace(this.s.charCodeAt(this.at))) this.at++; }
  literal(c: string): boolean { if (!this.s.startsWith(c, this.at)) return false; this.at += c.length; return true; }
  number(max: number, trim = true): number | undefined {
    if (trim) this.space();
    const first = this.at; let n = 0n;
    while (this.at - first < max && this.at < this.s.length) {
      const d = this.s.charCodeAt(this.at) - 48;
      if (d < 0 || d > 9) break;
      n = n * 10n + BigInt(d); this.at++;
      if (n > 9223372036854775807n) return undefined;
    }
    return this.at === first ? undefined : Number(n);
  }
  year(): number | undefined {
    this.space(); let sign = 1, signed = false;
    if (this.literal('-')) { sign = -1; signed = true; } else if (this.literal('+')) signed = true;
    const n = this.number(signed ? this.s.length : 4, false);
    return n === undefined ? undefined : n * sign;
  }
}
function dateParts(p: Scan, spaces: boolean): AgentDataDate | undefined {
  const y = p.year(); if (spaces) p.space();
  if (!p.literal('-')) return undefined;
  const m = p.number(2); if (spaces) p.space();
  if (!p.literal('-')) return undefined;
  const d = p.number(2);
  return y === undefined || m === undefined || d === undefined ? undefined : civil(y, m, d);
}
function parseDate(input: string, relaxed: boolean): AgentDataDate | undefined {
  if (!validScalars(input)) return undefined;
  const p = new Scan(input), date = dateParts(p, relaxed);
  if (relaxed) p.space();
  return p.at === input.length ? date : undefined;
}
export const parseAgentDataGrantDate = (input: string): AgentDataDate | undefined => parseDate(input, true);
export const parseAgentDataStoredDate = (input: string): AgentDataDate | undefined => parseDate(input, false);

function fraction(p: Scan): number | undefined {
  if (!p.literal('.')) return 0;
  const first = p.at; let n = 0, used = 0;
  while (p.at < p.s.length) {
    const d = p.s.charCodeAt(p.at) - 48; if (d < 0 || d > 9) break;
    if (used < 9) { n = n * 10 + d; used++; } p.at++;
  }
  if (p.at === first) return undefined;
  while (used++ < 9) n *= 10;
  return n;
}
function offset(p: Scan, relaxed: boolean): number | undefined {
  if (p.literal('Z') || p.literal('z')) return 0;
  if (relaxed && /^(?:UTC|utc|Utc|UTc|uTC|uTc|utC|UtC)/.test(p.s.slice(p.at, p.at + 3))) { p.at += 3; return 0; }
  let sign = 1;
  if (p.literal('-') || p.literal('−')) sign = -1; else if (!p.literal('+')) return undefined;
  // Chrono offset hours and minutes are exactly TWO ASCII digits even in relaxed mode.
  const two = (): number | undefined => { const start = p.at, n = p.number(2, false); return p.at - start === 2 ? n : undefined; };
  const h = two();
  if (relaxed) { while (p.at < p.s.length && (p.s[p.at] === ':' || whitespace(p.s.charCodeAt(p.at)))) p.at++; }
  else if (!p.literal(':')) return undefined;
  const m = two();
  return h === undefined || m === undefined || h > 23 || m > 59 ? undefined : sign * (h * 3600 + m * 60);
}
function parseInstant(input: string, relaxed: boolean): AgentDataInstant | undefined {
  if (!validScalars(input)) return undefined;
  const p = new Scan(input);
  let date: AgentDataDate | undefined;
  if (relaxed) date = dateParts(p, true);
  else {
    if (input.length < 19 || !/^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}/.test(input)) return undefined;
    date = civil(Number(input.slice(0, 4)), Number(input.slice(5, 7)), Number(input.slice(8, 10))); p.at = 10;
  }
  if (!date || !(p.literal('T') || p.literal('t') || p.literal(' '))) return undefined;
  const hour = p.number(2, relaxed); if (relaxed) p.space();
  if (!p.literal(':')) return undefined;
  const minute = p.number(2, relaxed); if (relaxed) p.space();
  if (!p.literal(':')) return undefined;
  const second = p.number(2, relaxed), nanos = fraction(p);
  if (hour === undefined || minute === undefined || second === undefined || nanos === undefined || hour > 23 || minute > 59 || second > 60) return undefined;
  if (relaxed) p.space();
  const zone = offset(p, relaxed); if (relaxed) p.space();
  if (zone === undefined || p.at !== input.length) return undefined;
  const seconds = date.days * 86400n + BigInt(hour * 3600 + minute * 60 + Math.min(second, 59) - zone);
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) return undefined;
  return { seconds, nanos: nanos + (second === 60 ? 1000000000 : 0) };
}
export const parseAgentDataGrantInstant = (input: string): AgentDataInstant | undefined => parseInstant(input, true);
export const parseAgentDataStoredInstant = (input: string): AgentDataInstant | undefined => parseInstant(input, false);
export function compareAgentDataInstants(a: AgentDataInstant, b: AgentDataInstant): -1 | 0 | 1 {
  return a.seconds < b.seconds ? -1 : a.seconds > b.seconds ? 1 : a.nanos < b.nanos ? -1 : a.nanos > b.nanos ? 1 : 0;
}
export function formatAgentDataUtcInstant(instant: AgentDataInstant): string {
  const { seconds, nanos } = instant;
  if (typeof seconds !== 'bigint' || seconds < MIN_SECONDS || seconds > MAX_SECONDS || !Number.isInteger(nanos) || nanos < 0 || nanos >= 2000000000 || (nanos >= 1000000000 && ((seconds % 60n + 60n) % 60n !== 59n))) throw Error('Invalid Agent Data instant');
  const days = floor(seconds, 86400n); let rem = Number(seconds - days * 86400n);
  const z = days + 719528n, era = floor(z, 146097n); let y = Number(era * 400n), d = Number(z - era * 146097n);
  while (d >= (leap(y) ? 366 : 365)) { d -= leap(y) ? 366 : 365; y++; }
  let m = 1; while (d >= lengths[m - 1]! + (m === 2 && leap(y) ? 1 : 0)) { d -= lengths[m - 1]! + (m === 2 && leap(y) ? 1 : 0); m++; }
  const date = civil(y, m, d + 1)!;
  const h = Math.floor(rem / 3600); rem %= 3600; const min = Math.floor(rem / 60), sec = rem % 60 + (nanos >= 1000000000 ? 1 : 0), sub = nanos % 1000000000;
  const f = sub === 0 ? '' : '.' + String(sub).padStart(9, '0').slice(0, sub % 1000000 === 0 ? 3 : sub % 1000 === 0 ? 6 : 9);
  return `${date.text}T${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}${f}Z`;
}
