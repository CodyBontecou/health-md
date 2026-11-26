import { anchoredCadenceIndex } from './automation-cadence.js';
import { isAutomationRefreshTimestamp } from './automation-refresh-occurrence.js';

type Candidate = readonly [offset: number, millis: number | null, admitted: boolean];
type Offsets = [backward: number, latest: number, next: number, forward: number];

function isCandidate(value: unknown): value is Candidate {
  return Array.isArray(value) && value.length === 3 && Number.isSafeInteger(value[0]) &&
    (value[1] === null || isAutomationRefreshTimestamp(value[1])) && typeof value[2] === 'boolean';
}

function isWeekday(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7;
}

function offsetsFor(basis: readonly unknown[]): { offsets: Offsets; beforeAnchor: boolean } | undefined {
  if (basis.length === 1 && basis[0] === 'daily') return { offsets: [-1, 0, 0, 1], beforeAnchor: false };
  const [, first, second, before] = basis;
  if (basis.length === 3 && basis[0] === 'weekly' && isWeekday(first) && isWeekday(second)) {
    const backward = -((first - second + 7) % 7);
    const forward = (second - first + 7) % 7;
    return { offsets: [backward - 7, backward, forward, forward + 7], beforeAnchor: false };
  }
  if (basis.length !== 4 || basis[0] !== 'custom' || typeof first !== 'number' || !Number.isSafeInteger(first) ||
      typeof second !== 'number' || !Number.isSafeInteger(second) || second < 1 || second > 2555 ||
      typeof before !== 'boolean' || (!before && first < 0)) return undefined;
  const offset = before ? 0 : anchoredCadenceIndex(first, second) * second;
  const offsets: Offsets = [offset - second, offset, offset, offset + second];
  return offsets.every(Number.isSafeInteger) ? { offsets, beforeAnchor: before } : undefined;
}

function choose(now: number, primary: Candidate, alternate: Candidate, future: boolean): number | null {
  if (primary[1] === null) return null;
  const selected = (primary[1] > now) === future ? primary : alternate;
  return selected[2] ? selected[1] : null;
}

/** Select Apple cadence boundaries from bounded Foundation calendar resolutions. */
export function compareAppleAutomationCadence(request: readonly unknown[]): string | undefined {
  if (request.length !== 4) return undefined;
  const [, now, basis, rows] = request;
  if (!isAutomationRefreshTimestamp(now) || !Array.isArray(basis) || !Array.isArray(rows) || rows.length !== 4) return undefined;
  const cursor = offsetsFor(basis);
  if (!cursor) return undefined;
  const [backward, latest, next, forward] = rows;
  if (!isCandidate(backward) || !isCandidate(latest) || !isCandidate(next) || !isCandidate(forward) ||
      ![backward, latest, next, forward].every((row, index) => row[0] === cursor.offsets[index])) return undefined;
  return JSON.stringify([
    cursor.beforeAnchor ? null : choose(now, latest, backward, false),
    choose(now, next, forward, true),
  ]);
}
