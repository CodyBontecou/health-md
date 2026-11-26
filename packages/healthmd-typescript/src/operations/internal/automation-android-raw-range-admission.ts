import { exactScalars } from '../../encoding/numbers.js';

type Instant = [seconds: bigint, nanos: number];

function readInstant(value: unknown): Instant | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [seconds, nanos] = value;
  if (typeof seconds !== 'string' || typeof nanos !== 'number' ||
      !Number.isInteger(nanos) || nanos < 0 || nanos > 999999999) return undefined;
  const exactSeconds = exactScalars.parseI64(seconds);
  return exactSeconds === undefined ? undefined : [exactSeconds, nanos];
}

function before(left: Instant, right: Instant): boolean {
  return left[0] < right[0] || (left[0] === right[0] && left[1] < right[1]);
}

/** Compare native raw point and interval admissions at exact half-open boundaries. */
export function compareAndroidRawRangeAdmission(request: readonly unknown[]): string | undefined {
  if (request.length !== 6) return undefined;
  const [, behavior, requestStart, requestEnd, recordStart, recordEnd] = request;
  const lower = readInstant(requestStart);
  const upper = readInstant(requestEnd);
  const start = recordStart === null ? null : readInstant(recordStart);
  const end = recordEnd === null ? null : readInstant(recordEnd);
  if (!lower || !upper || !before(lower, upper) || start === undefined || end === undefined) return undefined;
  if (behavior === 'UNBOUNDED_NON_TEMPORAL') return JSON.stringify([true]);
  if (behavior === 'INSTANT' && start !== null && end === null) {
    return JSON.stringify([!before(start, lower) && before(start, upper)]);
  }
  if (behavior === 'OVERLAP' && start !== null && end !== null) {
    return JSON.stringify([before(start, upper) && before(lower, end)]);
  }
  return undefined;
}
