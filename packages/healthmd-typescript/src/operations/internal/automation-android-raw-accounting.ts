import { decodeBase64 } from '../../encoding/base64-standard-decode.js';

type RecordRanks = [wire: number, endpoint: number | null, medicalCandidate: number | null];
const maximumRows = 128;
const absentRank = 0xffff;
const headerBytes = 5;
const maximumRankFrameBytes = headerBytes + maximumRows * (1 + 3 + 1) * 2;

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
  if (!isRank(medical) || !Array.isArray(declared) || declared.length > maximumRows || !declared.every(isRank) ||
      new Set(declared).size !== declared.length || !Array.isArray(records) || records.length > maximumRows ||
      !records.every(isRecord) || !Array.isArray(issues) || issues.length > maximumRows || !issues.every(isOptionalRank)) {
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

/** Three row counts, then little-endian medical, declaration, record and issue ranks. */
export function compareAndroidRawManifestAccountingRanks(request: readonly unknown[], chunk: string): string | undefined {
  if (request.length !== 1) return undefined;
  const bytes = decodeBase64(chunk, maximumRankFrameBytes);
  if (!bytes || bytes.length < headerBytes) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const definitionCount = view.getUint8(0);
  const recordCount = view.getUint8(1);
  const issueCount = view.getUint8(2);
  if (definitionCount > maximumRows || recordCount > maximumRows || issueCount > maximumRows ||
      bytes.length !== headerBytes + (definitionCount + recordCount * 3 + issueCount) * 2) return undefined;
  let offset = 3;
  function rank() {
    const value = view.getUint16(offset, true);
    offset += 2;
    return value;
  }
  function optionalRank() {
    const value = rank();
    return value === absentRank ? null : value;
  }
  const medical = rank();
  const definitions = Array.from({ length: definitionCount }, rank);
  const records = Array.from({ length: recordCount }, () => [rank(), optionalRank(), optionalRank()]);
  const issues = Array.from({ length: issueCount }, optionalRank);
  return compareAndroidRawManifestAccounting([request[0], medical, definitions, records, issues]);
}
