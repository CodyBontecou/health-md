import { deviceNameOrderPolicy } from '../generated/device-name-order-policy.js';

// Rust 1.88 / Unicode 16 lowercase data. This is independent of the render
// normalization/casefold policy; names retain controls, distinctions and bytes.
const lowercase = new Map(deviceNameOrderPolicy.changed_scalar_lowercase.map(([point, mapped]) =>
  [point, mapped.map(value => String.fromCodePoint(value)).join('')] as const));
const cased = new Set(deviceNameOrderPolicy.effective_cased);
const ignorable = new Set(deviceNameOrderPolicy.effective_case_ignorable);

/** Default Rust str::to_lowercase, including original-scalar final-sigma context. */
export function rust188Lowercase(name: string): string {
  const scalars: number[] = [];
  for (const scalar of name) {
    const point = scalar.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) throw Error('device name contains an invalid Unicode scalar');
    scalars.push(point);
  }
  // Cache the next nonignorable role to avoid rescanning long combining runs.
  const followingCased: boolean[] = new Array(scalars.length);
  let nextCased = false;
  for (let index = scalars.length - 1; index >= 0; index--) {
    followingCased[index] = nextCased;
    const point = scalars[index]!;
    if (!ignorable.has(point)) nextCased = cased.has(point);
  }
  const result: string[] = [];
  let precedingCased = false;
  for (let index = 0; index < scalars.length; index++) {
    const point = scalars[index]!;
    if (point === 0x03a3) {
      result.push(precedingCased && !followingCased[index] ? '\u03c2' : '\u03c3');
    } else {
      result.push(lowercase.get(point) ?? String.fromCodePoint(point));
    }
    // Context belongs to the original scalar, before mapping/expansion.
    if (!ignorable.has(point)) precedingCased = cased.has(point);
  }
  return result.join('');
}

function compareScalarKeys(left: string, right: string): number {
  let first = 0, second = 0;
  while (first < left.length && second < right.length) {
    const a = left.codePointAt(first)!, b = right.codePointAt(second)!;
    if (a !== b) return a < b ? -1 : 1;
    first += a > 0xffff ? 2 : 1;
    second += b > 0xffff ? 2 : 1;
  }
  return first < left.length ? 1 : second < right.length ? -1 : 0;
}

/** Scalar lexicographic order equals unsigned UTF-8 order for valid scalar keys. */
export function stableRust188NameOrder<T extends { readonly name: string }>(values: readonly T[]): T[] {
  return values.map((value, ordinal) => ({ value, ordinal, key: rust188Lowercase(value.name) }))
    .sort((left, right) => compareScalarKeys(left.key, right.key) || left.ordinal - right.ordinal)
    .map(entry => entry.value);
}
