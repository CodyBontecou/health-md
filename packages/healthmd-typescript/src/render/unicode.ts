import { unicodeRenderPolicy } from '../generated/unicode-render-policy.js';

// Render artifact identity uses independently pinned normalization and folding
// revisions. Desktop generated-file paths retain their separate NFD policy.
const decompositions = new Map(unicodeRenderPolicy.compatibility_decompositions);
const combiningClasses = new Map(unicodeRenderPolicy.combining_classes);
const casefolds = new Map(unicodeRenderPolicy.full_non_turkic_casefolds);
const scalarCount = 0x110000;
const compositions = new Map<number, number>();
for (const [starter, next, composite] of unicodeRenderPolicy.canonical_compositions) {
  // At most 0x10ffff * 0x110000 + 0x10ffff: exact within binary64 integers.
  compositions.set(starter * scalarCount + next, composite);
}

interface CombiningMark { scalar: number; combiningClass: number; order: number }

function nfkc(input: readonly number[]): number[] {
  const ordered: number[] = [];
  const marks: CombiningMark[] = [];
  let requiresSorting = false;
  let previousClass = 0;

  function flushMarks(): void {
    if (requiresSorting) {
      // Explicit ordinal tie-breaking preserves equal classes even if a host's
      // sort implementation changes. No mark may move across a class-zero starter.
      marks.sort((left, right) => left.combiningClass - right.combiningClass || left.order - right.order);
    }
    for (const mark of marks) ordered.push(mark.scalar);
    marks.length = 0;
    previousClass = 0;
    requiresSorting = false;
  }

  function appendDecomposed(scalar: number): void {
    const combiningClass = combiningClasses.get(scalar) ?? 0;
    if (combiningClass === 0) {
      flushMarks();
      ordered.push(scalar);
    } else {
      if (combiningClass < previousClass) requiresSorting = true;
      marks.push({ scalar, combiningClass, order: marks.length });
      previousClass = combiningClass;
    }
  }

  for (const scalar of input) {
    const decomposition = decompositions.get(scalar);
    // The public Rust decompose_compatible output is already recursively decomposed.
    if (decomposition) {
      for (const part of decomposition) appendDecomposed(part);
    } else appendDecomposed(scalar);
  }
  flushMarks();

  const composed: number[] = [];
  let starterIndex = -1;
  let starter = 0;
  let lastClass = 0;
  for (const scalar of ordered) {
    const combiningClass = combiningClasses.get(scalar) ?? 0;
    if (starterIndex >= 0 && (lastClass === 0 || lastClass < combiningClass)) {
      const composite = compositions.get(starter * scalarCount + scalar);
      if (composite !== undefined) {
        composed[starterIndex] = composite;
        starter = composite;
        // A consumed mark does not block the next composition. This also permits
        // class-zero Hangul L+V and LV+T pairs from the same derived table.
        continue;
      }
    }
    if (combiningClass === 0) {
      starterIndex = composed.length;
      starter = scalar;
    }
    composed.push(scalar);
    lastClass = combiningClass;
  }
  return composed;
}

/** Unicode17 NFKC -> Unicode9 full NonTurkic fold -> Unicode17 NFKC.
 *
 * Reject malformed native UTF-16 instead of allowing a host to replace it. This
 * function only computes identity; the renderer separately admits bounded paths.
 */
export function renderPathCollisionKey(value: string): string | undefined {
  const scalars: number[] = [];
  for (const character of value) {
    const scalar = character.codePointAt(0)!;
    if (scalar >= 0xd800 && scalar <= 0xdfff) return undefined;
    scalars.push(scalar);
  }
  const folded: number[] = [];
  for (const scalar of nfkc(scalars)) {
    const replacement = casefolds.get(scalar);
    if (replacement) {
      for (const part of replacement) folded.push(part);
    } else folded.push(scalar);
  }
  const characters: string[] = [];
  for (const scalar of nfkc(folded)) characters.push(String.fromCodePoint(scalar));
  // Avoid a variadic call/spread limit for long valid strings and large mark runs.
  return characters.join('');
}
