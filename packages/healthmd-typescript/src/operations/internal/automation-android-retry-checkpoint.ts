type Group = [idRank: number, fireMillis: number, firstOwnerDay: number | null];

const maximumGroups = 32;

function isSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isOptionalInteger(value: unknown): value is number | null {
  return value === null || isSafeInteger(value);
}

function isRank(value: unknown): value is number {
  return isSafeInteger(value) && value >= 0 && value <= 2 * maximumGroups;
}

function isGroupList(value: unknown): value is Group[] {
  return Array.isArray(value) && value.length <= maximumGroups &&
    value.every(row => Array.isArray(row) && row.length === 3 &&
      isRank(row[0]) && isSafeInteger(row[1]) && isOptionalInteger(row[2]));
}

/** Select the exact retained and replacement rows for a native retry checkpoint. */
export function compareAndroidRetryCheckpoint(request: readonly unknown[]): string | undefined {
  if (request.length !== 6) return undefined;
  const [, previousFrontier, completed, attempted, pending, replacements] = request;
  if (!isOptionalInteger(previousFrontier) || !isOptionalInteger(completed) ||
      (attempted !== null && !isRank(attempted)) || !isGroupList(pending) || !isGroupList(replacements)) {
    return undefined;
  }

  const selected = new Map<number, { index: number; fire: number; day: number }>();
  [...pending, ...replacements].forEach(([rank, fire, day], index) => {
    if (day !== null && (index >= pending.length || rank !== attempted) && !selected.has(rank)) {
      selected.set(rank, { index, fire, day });
    }
  });
  const ordered = [...selected].sort(([leftRank, left], [rightRank, right]) =>
    left.fire - right.fire || left.day - right.day || leftRank - rightRank);
  const frontier = previousFrontier === null ? completed :
    completed === null ? previousFrontier : Math.max(previousFrontier, completed);
  return JSON.stringify([frontier, ordered.map(([, group]) => group.index)]);
}
