const maximumConnectedProviders = 64;

function isProviderRank(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximumConnectedProviders + 1;
}

/** Select raw provider preferences by their native identity and ordering ranks. */
export function compareAndroidRawProviderSelection(request: readonly unknown[]): string | undefined {
  if (request.length !== 4) return undefined;
  const [, requested, allConnected, connected] = request;
  if (!isProviderRank(requested) || !isProviderRank(allConnected) ||
      !Array.isArray(connected) || connected.length > maximumConnectedProviders || !connected.every(isProviderRank)) {
    return undefined;
  }
  if (requested !== allConnected) return JSON.stringify([requested]);
  return JSON.stringify([...new Set(connected)].filter(rank => rank !== allConnected).sort((left, right) => left - right));
}
