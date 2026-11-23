import { exactScalars } from '../../encoding/numbers.js';
import {
  decodeAgentDataIngestManifest, isIngestCoverage, isIngestDigest, isIngestOwnerDate,
  type IngestCompleteness,
} from '../../operations/agent-data-ingest-manifest.js';

interface NativeGatewayPartition {
  readonly owner_date: string;
  readonly authoritative: {
    readonly revision_id: string;
    readonly completeness: IngestCompleteness;
  };
  readonly complete_revision_present: boolean;
  readonly partial_revision_present: boolean;
}

interface NativeGatewayFacts {
  readonly role: 'complete' | 'finalized_partial' | 'integrity_refusal' | 'manifest_refusal';
  readonly manifest: Uint8Array;
  readonly artifactByteCount: string;
  readonly artifactSha256: string | null;
  readonly partition: NativeGatewayPartition | null;
}

function copyPartition(value: NativeGatewayPartition): NativeGatewayPartition {
  const { owner_date, authoritative, complete_revision_present, partial_revision_present } = value;
  if (!isIngestOwnerDate(owner_date) || !isIngestDigest(authoritative.revision_id) ||
      typeof complete_revision_present !== 'boolean' || typeof partial_revision_present !== 'boolean') {
    throw Error('invalid native partition');
  }
  const completeness = authoritative.completeness;
  if (completeness.type === 'complete' && complete_revision_present) {
    return { owner_date, authoritative: { revision_id: authoritative.revision_id, completeness: { type: 'complete' } },
      complete_revision_present, partial_revision_present };
  }
  if (completeness.type !== 'partial' || completeness.finalized !== true ||
      complete_revision_present || !partial_revision_present ||
      !Array.isArray(completeness.covered_owner_dates) || !isIngestCoverage(completeness.covered_owner_dates)) {
    throw Error('invalid native completeness');
  }
  return { owner_date, authoritative: { revision_id: authoritative.revision_id,
    completeness: { type: 'partial', finalized: true, covered_owner_dates: [...completeness.covered_owner_dates] } },
    complete_revision_present, partial_revision_present };
}

/** Independently project the upload and the native authoritative partition for comparison. */
export async function projectAgentDataGatewayReceipt(facts: NativeGatewayFacts) {
  const parsed = await decodeAgentDataIngestManifest(facts.manifest, 'gateway', async () => {});
  const response = { schema: 'healthmd.agent_ingest_response', schema_version: 1 };
  if (facts.role === 'manifest_refusal') {
    if (parsed.status !== 'rejected' || facts.partition !== null ||
        facts.artifactSha256 !== null || facts.artifactByteCount !== '0') {
      throw Error('invalid manifest refusal');
    }
    return { ...response, outcome: 'rejected', rejection: { code: parsed.code } };
  }
  if (parsed.status !== 'valid') throw Error('invalid observed manifest');
  const manifest = parsed.manifest;
  const actualCount = exactScalars.parseU64(facts.artifactByteCount);
  if (actualCount === undefined) throw Error('invalid observed length');
  const partition = facts.partition === null ? null : copyPartition(facts.partition);
  const matchesLength = actualCount === BigInt(manifest.byteCount);
  if (matchesLength && !isIngestDigest(facts.artifactSha256)) throw Error('invalid measured digest');
  if (!matchesLength || facts.artifactSha256 !== manifest.sha256) {
    if (facts.role !== 'integrity_refusal' || (partition !== null && partition.owner_date !== manifest.ownerDate)) {
      throw Error('invalid integrity observation');
    }
    return { ...response, outcome: 'rejected', ...(partition === null ? {} : { partition }),
      rejection: { code: matchesLength ? 'checksum_invalid' : 'truncated' } };
  }

  const role = manifest.completeness.type === 'complete' ? 'complete' : 'finalized_partial';
  if (facts.role !== role || partition === null) throw Error('invalid committed observation');
  return { ...response, outcome: 'accepted',
    stored: { byte_count: manifest.byteCount, completeness: manifest.completeness, revision_id: manifest.sha256 },
    partition };
}
