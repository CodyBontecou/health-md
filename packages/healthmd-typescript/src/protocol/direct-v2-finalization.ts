import { exactScalars } from '../encoding/numbers.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { identifier } from './direct-v2-json-shape.js';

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

type PartitionCount = Journal['partitions'][number];
const pageSize = 128;
const maxPartitions = 16_384;
const maxManifests = 4096;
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

function inventoryCount(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= limit;
}

function inventoryItem(value: unknown): value is [string, string, ...unknown[]] {
  return Array.isArray(value) && typeof value[0] === 'string' && identifier({ kind: 'string', value: value[0] }) &&
    typeof value[1] === 'string' && exactScalars.parseU64(value[1]) !== undefined;
}

/** Read only the inventory of the authenticated finalization currently held by native. */
export async function readAdmittedDirectV2FinalizationArtifacts(
  request: DirectV2Finalize,
  canonicalRequest: Uint8Array,
  readPage: (offset: number) => Promise<unknown>,
  sha256: (bytes: Uint8Array) => Promise<string>,
): Promise<ReadonlySet<string> | undefined> {
  const requestBody = decodeUtf8(canonicalRequest);
  if (!requestBody) return undefined;
  const partitions: PartitionCount[] = [];
  const manifests: ArtifactCount[] = [];
  let counts: { partitions: number; manifests: number } | undefined;
  for (let offset = 0; ; offset += pageSize) {
    const raw = await readPage(offset);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const page = raw as Record<string, unknown>;
    if (page.offset !== offset || page.job !== request.job || page.session !== request.session ||
        !inventoryCount(page.partitionCount, maxPartitions) || !inventoryCount(page.manifestCount, maxManifests)) return undefined;
    counts ??= { partitions: page.partitionCount, manifests: page.manifestCount };
    if (page.partitionCount !== counts.partitions || page.manifestCount !== counts.manifests ||
        !Array.isArray(page.partitions) || !Array.isArray(page.manifests) ||
        page.partitions.length !== Math.min(pageSize, Math.max(0, counts.partitions - offset)) ||
        page.manifests.length !== Math.min(pageSize, Math.max(0, counts.manifests - offset))) return undefined;
    for (const row of page.partitions) {
      if (!inventoryItem(row) || row.length !== 3 || typeof row[2] !== 'string' ||
          row[2].length !== 64 || !/^[0-9a-f]+$/.test(row[2])) return undefined;
      partitions.push({ artifact: row[0], bytes: row[1], sha256: row[2] });
    }
    for (const row of page.manifests) {
      if (!inventoryItem(row) || row.length !== 2) return undefined;
      manifests.push({ artifact: row[0], bytes: row[1] });
    }
    if (partitions.length === counts.partitions && manifests.length === counts.manifests) break;
  }
  const journal = { job: request.job, session: request.session, requestBody, partitions, manifests };
  if ((await planDirectV2Finalization(request, journal, sha256)).action !== 'admit') return undefined;
  return new Set(manifests.map(item => item.artifact));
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
  const manifestIds = new Set(journal.manifests.map(item => item.artifact));
  if (manifestIds.size !== journal.manifests.length) return refuse('artifact transfer is incomplete');
  for (const part of journal.partitions) {
    if (!manifestIds.has(part.artifact)) return refuse('artifact transfer is incomplete');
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
