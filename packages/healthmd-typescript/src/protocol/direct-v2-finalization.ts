import { encodeUtf8 } from '../encoding/utf8.js';

interface Binding {
  readonly job: string;
  readonly session: string;
}

export interface DirectV2Finalize extends Binding {
  readonly fingerprint: string;
  readonly partitions: string;
  readonly bytes: string;
  readonly terminalDigest: string | null;
}

interface ArtifactCount {
  readonly artifact: string;
  readonly bytes: string;
}

interface Journal extends Binding {
  readonly requestBody: string;
  readonly partitions: readonly (ArtifactCount & { readonly sha256: string })[];
  readonly manifests: readonly ArtifactCount[];
}

const maxJobBytes = 64n * 1024n ** 3n;
const maxU64 = (1n << 64n) - 1n;
const refuse = (reason: string) => ({ action: 'refuse' as const, reason });

function checkedTotal(items: readonly ArtifactCount[]): bigint | undefined {
  let total = 0n;
  for (const item of items) {
    total += BigInt(item.bytes);
    if (total > maxU64) return undefined;
  }
  return total;
}

/** Compare a finalization request with the manifest and committed partition inventory. */
export async function planDirectV2Finalization(
  request: DirectV2Finalize, journal: Journal, sha256: (bytes: Uint8Array) => Promise<string>,
) {
  const body = encodeUtf8(journal.requestBody);
  if (!body) throw Error('invalid native v2 request bytes');
  const fingerprint = await sha256(body);
  const totalBytes = checkedTotal(journal.partitions);
  if (totalBytes === undefined) return refuse('transfer byte count overflow');
  const manifestBytes = checkedTotal(journal.manifests);
  if (manifestBytes === undefined) return refuse('manifest byte count overflow');
  if (totalBytes > maxJobBytes || manifestBytes > maxJobBytes) {
    return refuse('direct transfer exceeds the per-job byte limit');
  }
  if (request.session !== journal.session || request.job !== journal.job || request.fingerprint !== fingerprint ||
      BigInt(request.partitions) !== BigInt(journal.partitions.length) || BigInt(request.bytes) !== totalBytes ||
      totalBytes !== manifestBytes || request.terminalDigest !== (journal.partitions.at(-1)?.sha256 ?? null) ||
      journal.manifests.length === 0) {
    return refuse('v2 transfer finalization does not match durable state');
  }

  const coverage = new Map<string, bigint>();
  for (const part of journal.partitions) {
    coverage.set(part.artifact, (coverage.get(part.artifact) ?? 0n) + BigInt(part.bytes));
  }
  if (journal.manifests.some(item => (coverage.get(item.artifact) ?? 0n) !== BigInt(item.bytes))) {
    return refuse('artifact transfer is incomplete');
  }
  return { action: 'admit' as const };
}

interface Published extends Binding {
  readonly responseBytes: string;
  readonly responseSha256: string;
  readonly skipped: boolean;
}

/** Project a final acknowledgement from the already-published native response. */
export function projectDirectV2FinalAcknowledgement(request: DirectV2Finalize, published: Published) {
  return {
    job_id: published.job,
    session_id: published.session,
    accepted: true,
    total_partitions: request.partitions,
    total_bytes: request.bytes,
    ...(request.terminalDigest === null ? {} : { final_partition_sha256: request.terminalDigest }),
    response_byte_count: published.responseBytes,
    response_sha256: published.responseSha256,
    message: published.skipped ? 'Android export processed with skipped notes.' : 'Android export validated and committed.',
  };
}

type FinalIdentity = Pick<DirectV2Finalize, 'job' | 'session' | 'partitions' | 'bytes' | 'terminalDigest'>;

export function matchesDirectV2FinalAcknowledgement(request: FinalIdentity, acknowledgement: FinalIdentity): boolean {
  return request.job === acknowledgement.job && request.session === acknowledgement.session &&
    request.partitions === acknowledgement.partitions && request.bytes === acknowledgement.bytes &&
    request.terminalDigest === acknowledgement.terminalDigest;
}
