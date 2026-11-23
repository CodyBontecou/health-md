import {
  isIngestCoverage, isIngestDigest, isIngestOwnerDate,
  type AgentDataIngestManifest, type IngestCompleteness,
} from './agent-data-ingest-manifest.js';
import { exactScalars } from '../encoding/numbers.js';

interface IngestRevisionFacts {
  readonly revisionId: string;
  readonly ownerDate: string;
  readonly completeness: 'complete' | 'partial';
  /** Persisted coverage. A complete upgrade can retain the old partial value on disk. */
  readonly coveredOwnerDates: readonly string[] | null;
  readonly byteCount: number;
}

export interface IngestPartitionRow extends IngestRevisionFacts {
  readonly ingestSequence: string;
}

type IngestPromotion = Pick<AgentDataIngestManifest, 'sha256' | 'ownerDate' | 'byteCount' | 'completeness'>;
type PositionedRevision = IngestRevisionFacts & { readonly position: bigint | 'append' };

function viewFor(ownerDate: string, rows: Iterable<PositionedRevision>) {
  let best: PositionedRevision | undefined;
  let complete = false, partial = false;
  for (const row of rows) {
    if (row.ownerDate !== ownerDate) continue;
    if (row.completeness === 'complete') complete = true;
    else partial = true;
    if (best === undefined || (row.completeness === best.completeness
      ? row.position === 'append' || (best.position !== 'append' && row.position > best.position)
      : row.completeness === 'complete')) best = row;
  }
  if (best === undefined) return undefined;
  const completeness: IngestCompleteness = best.completeness === 'complete'
    ? { type: 'complete' }
    : { type: 'partial', finalized: true, covered_owner_dates: best.coveredOwnerDates! };
  return { owner_date: ownerDate, authoritative: { revision_id: best.revisionId, completeness },
    complete_revision_present: complete, partial_revision_present: partial };
}

function revisionFacts(
  upload: IngestPromotion, retained: PositionedRevision | undefined,
): PositionedRevision {
  const incomingCoverage = upload.completeness.type === 'partial' ? upload.completeness.covered_owner_dates : null;
  if (retained === undefined) {
    return { revisionId: upload.sha256, ownerDate: upload.ownerDate, byteCount: upload.byteCount,
      completeness: upload.completeness.type, coveredOwnerDates: incomingCoverage, position: 'append' };
  }
  return { ...retained,
    completeness: upload.completeness.type === 'complete' ? 'complete' : retained.completeness,
    coveredOwnerDates: retained.completeness === 'partial' && incomingCoverage !== null
      ? incomingCoverage : retained.coveredOwnerDates };
}

/**
 * Plan a verified upload against rows from its requested owner date and, if the
 * digest already exists elsewhere, the digest's existing owner date. The
 * database owner must obtain both sets in one transaction snapshot.
 */
export function planAgentDataIngestPromotion(upload: IngestPromotion, preimage: readonly IngestPartitionRow[]) {
  const rows = new Map<string, PositionedRevision>();
  const positions = new Set<bigint>();
  for (const row of preimage) {
    const position = typeof row.ingestSequence === 'string' ? exactScalars.parseI64(row.ingestSequence) : undefined;
    if (!isIngestDigest(row.revisionId) || !isIngestOwnerDate(row.ownerDate) ||
        position === undefined || position <= 0n || String(position) !== row.ingestSequence ||
        !Number.isSafeInteger(row.byteCount) || row.byteCount < 1 || row.byteCount > 67_108_864 ||
        (row.completeness !== 'complete' && row.completeness !== 'partial') ||
        (row.coveredOwnerDates === null ? row.completeness === 'partial' :
          !Array.isArray(row.coveredOwnerDates) || !isIngestCoverage(row.coveredOwnerDates))) {
      throw Error('invalid native ingest revision');
    }
    if (rows.has(row.revisionId) || positions.has(position)) {
      throw Error('invalid native ingest revision identity');
    }
    positions.add(position);
    const { ingestSequence: _, ...facts } = row;
    rows.set(row.revisionId, { ...facts,
      coveredOwnerDates: row.coveredOwnerDates === null ? null : [...row.coveredOwnerDates], position });
  }

  const before = viewFor(upload.ownerDate, rows.values());
  const revision = revisionFacts(upload, rows.get(upload.sha256));
  rows.set(upload.sha256, revision);
  const requested = viewFor(upload.ownerDate, rows.values());
  const partition = requested ?? viewFor(revision.ownerDate, rows.values())!;
  const previousId = before?.authoritative.revision_id;
  const currentId = requested?.authoritative.revision_id;
  const supersession = previousId !== undefined && currentId !== undefined && previousId !== currentId
    ? { relativePath: `ingest-partition:${upload.ownerDate}`, supersededRevisionId: previousId,
        supersedingRevisionId: currentId }
    : null;
  const { position, ...values } = revision;
  return {
    revision: { ...values, ingestSequence: position === 'append' ? null : String(position) },
    supersession,
    receipt: { schema: 'healthmd.agent_ingest_response', schema_version: 1, outcome: 'accepted',
      stored: { byte_count: upload.byteCount, completeness: upload.completeness, revision_id: upload.sha256 },
      partition },
  };
}
