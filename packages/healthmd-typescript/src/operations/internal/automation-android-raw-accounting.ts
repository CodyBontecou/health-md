type RecordRanks = [wire: number, endpoint: number | null, medicalCandidate: number | null];

function isRank(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 640;
}

function isOptionalRank(value: unknown): value is number | null {
  return value === null || isRank(value);
}

function isRecord(value: unknown): value is RecordRanks {
  return Array.isArray(value) && value.length === 3 && isRank(value[0]) &&
    isOptionalRank(value[1]) && isOptionalRank(value[2]);
}

function increment(counts: Map<number, number>, key: number) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** Compare raw manifest counts from the bounded, already-emitted records and issues. */
export function compareAndroidRawManifestAccounting(request: readonly unknown[]): string | undefined {
  if (request.length !== 5) return undefined;
  const [, medical, declared, records, issues] = request;
  if (!isRank(medical) || !Array.isArray(declared) || declared.length > 128 || !declared.every(isRank) ||
      new Set(declared).size !== declared.length || !Array.isArray(records) || records.length > 128 ||
      !records.every(isRecord) || !Array.isArray(issues) || issues.length > 128 || !issues.every(isOptionalRank)) {
    return undefined;
  }
  const definitionKeys = new Set(declared);
  const typeCounts = new Map<number, number>();
  const recordCounts = new Map<number, number>();
  const issueCounts = new Map<number, number>();
  for (const [wire, endpoint, medicalCandidate] of records) {
    increment(typeCounts, wire);
    const subtype = wire === medical && medicalCandidate !== null && definitionKeys.has(medicalCandidate)
      ? medicalCandidate : wire;
    increment(recordCounts, endpoint ?? subtype);
  }
  for (const issue of issues) {
    if (issue !== null) increment(issueCounts, issue);
  }
  const wireCounts = [...typeCounts].sort(([left], [right]) => left - right);
  const reports = [...declared].sort((left, right) => left - right).map(key => [
    key, recordCounts.get(key) ?? 0, issueCounts.get(key) ?? 0,
  ]);
  return JSON.stringify([records.length, issues.length, wireCounts, reports]);
}
