import {
  completeAgentDataUploadReceipt, completePreviouslyIndexedAgentDataReceipt, freshFinalizedPartialReceipt,
  verifyCompleteAgentDataUpload, verifyFreshFinalizedPartialUpload,
} from '../../operations/agent-data-ingest-replay.js';

interface NativeGatewayFacts {
  readonly role: 'complete' | 'finalized_partial';
  readonly manifest: Uint8Array;
  readonly artifactByteCount: string;
  readonly artifactSha256: string;
  readonly partition: {
    readonly owner_date: string;
    readonly authoritative: {
      readonly revision_id: string;
      readonly completeness: { readonly type: 'complete' } |
        { readonly type: 'partial'; readonly finalized: boolean; readonly covered_owner_dates: readonly string[] };
    };
    readonly complete_revision_present: boolean;
    readonly partial_revision_present: boolean;
  };
}

/** Compare a private accepted receipt using measured upload bytes and a committed partition view. */
export async function projectAgentDataGatewayReceipt(facts: NativeGatewayFacts) {
  const ports = {
    async readManifest() { return facts.manifest; },
    async readArtifactByteCount() { return facts.artifactByteCount; },
    async hashArtifact() { return facts.artifactSha256; },
    async yieldToHost() {},
  };
  const partition = facts.partition;
  const snapshot = {
    ownerDate: partition.owner_date,
    revisionId: partition.authoritative.revision_id,
    byteCountDecimal: facts.artifactByteCount,
    completeRevisionPresent: partition.complete_revision_present,
    partialRevisionPresent: partition.partial_revision_present,
  };
  const completeness = partition.authoritative.completeness;
  if (facts.role === 'complete') {
    if (completeness.type !== 'complete') throw Error('invalid committed completeness');
    const manifest = await verifyCompleteAgentDataUpload(ports);
    return snapshot.partialRevisionPresent
      ? completePreviouslyIndexedAgentDataReceipt(manifest, snapshot)
      : completeAgentDataUploadReceipt(manifest, snapshot);
  }
  if (completeness.type !== 'partial' || !completeness.finalized || completeness.covered_owner_dates.length !== 1) {
    throw Error('invalid committed coverage');
  }
  const manifest = await verifyFreshFinalizedPartialUpload(ports);
  return freshFinalizedPartialReceipt(manifest, snapshot, completeness.covered_owner_dates[0]!);
}
