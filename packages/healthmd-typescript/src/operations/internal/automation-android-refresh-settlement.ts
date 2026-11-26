function isNativeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

/** Compare whether the native result satisfies the admitted Today Refresh slot. */
export function compareAndroidRefreshSettlement(request: readonly unknown[]): string | undefined {
  if (request.length !== 8) return undefined;
  const [, slot, hasOwnerDay, raw, cancelled, successes, total, unresolved] = request;
  if ((slot !== null && (typeof slot !== 'number' || !Number.isSafeInteger(slot))) ||
      typeof hasOwnerDay !== 'boolean' || typeof raw !== 'boolean' || typeof cancelled !== 'boolean' ||
      !isNativeCount(successes) || !isNativeCount(total) || typeof unresolved !== 'boolean') return undefined;

  const settled = raw && !cancelled ? total > 0 && successes === total : !unresolved;
  return JSON.stringify([hasOwnerDay && settled ? slot : null]);
}
