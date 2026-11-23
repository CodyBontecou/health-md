import { exactScalars } from '../encoding/numbers.js';
import { isIngestDigest } from './agent-data-ingest-manifest.js';
import { agentDataContentRevisionInput } from './internal/agent-data-content-revision.js';

const maximumSources = 10_000;
type Digest = (bytes: Uint8Array) => Promise<string>;

interface SourceAssociation {
  readonly relativePath: string;
  readonly artifactId: string;
}

interface Supersession {
  readonly relativePath: string;
  readonly supersededArtifactId: string;
  readonly supersedingArtifactId: string;
}

export interface AgentDataImportPreimage {
  readonly indexRevision: string;
  readonly artifactCount: string;
  readonly recordCount: string;
  /** The native snapshot may limit these identities to the current candidates and paths. */
  readonly existingArtifactIds: readonly string[];
  readonly sources: readonly SourceAssociation[];
  readonly supersessions: readonly Supersession[];
}

export type AgentDataImportCandidate = { readonly relativePath: string } & (
  { readonly status: 'ignored' | 'invalid' } |
  { readonly status: 'indexed'; readonly artifactId: string; readonly recordCount: string }
);

interface PendingMutation extends SourceAssociation {
  readonly insertedRecordCount: string | null;
  readonly association: 'insert' | 'touch';
  readonly supersessionObservations: number;
  readonly appendedSupersessions: readonly string[];
}

function count(value: string) {
  const parsed = typeof value === 'string' ? exactScalars.parseI64(value) : undefined;
  if (parsed === undefined || parsed < 0n || String(parsed) !== value) throw Error('invalid native import count');
  return parsed;
}

function artifactId(value: string) {
  if (!isIngestDigest(value)) throw Error('invalid native import artifact identity');
  return value;
}

function path(value: string) {
  const encoded = typeof value === 'string' ? exactScalars.encodeUtf8(value) : undefined;
  if (encoded === undefined || encoded.length === 0 || encoded.length > 4096) throw Error('invalid native import path');
  return value;
}

async function revision(transcript: string, hash: Digest) {
  return artifactId(await hash(agentDataContentRevisionInput(transcript)));
}

export function deriveInitialAgentDataContentRevision(storeId: string, hash: Digest) {
  if (typeof storeId !== 'string') throw Error('invalid native import store identity');
  return revision(storeId, hash);
}

function edgeKey(relativePath: string, before: string, after: string) {
  return JSON.stringify([relativePath, before, after]);
}

function receiptJson(fields: Readonly<Record<string, string | number | bigint | boolean>>) {
  const lines = Object.keys(fields).sort().map(key => {
    const value = fields[key]!;
    return `  ${JSON.stringify(key)}: ${typeof value === 'bigint' ? String(value) : JSON.stringify(value)}`;
  });
  return '{\n' + lines.join(',\n') + '\n}\n';
}

export function renderAgentDataImportReceipt(
  counters: {
    scanned: number; imported: number; duplicates: number; ignored: number; invalid: number;
    supersessions: bigint; artifactCount: bigint; recordCount: bigint; indexRevision: string;
  },
) {
  return receiptJson({
    schema: 'healthmd.agent_data_import',
    schema_version: 1,
    status: 'success',
    database_schema_version: 2,
    scanned_file_count: counters.scanned,
    imported_artifact_count: counters.imported,
    duplicate_artifact_count: counters.duplicates,
    ignored_file_count: counters.ignored,
    invalid_file_count: counters.invalid,
    supersession_observation_count: counters.supersessions,
    artifact_count: counters.artifactCount,
    record_count: counters.recordCount,
    index_revision: counters.indexRevision,
    non_destructive: true,
  });
}

/**
 * Plan a successful import against one consistent snapshot of the native store.
 * A mutation orders the artifact insert, when present, before the source upsert.
 * Native storage supplies the write timestamps and retains transaction authority.
 */
export async function planAgentDataImport(
  input: readonly AgentDataImportCandidate[], preimage: AgentDataImportPreimage, hash: Digest,
) {
  if (!Array.isArray(input) || input.length > maximumSources ||
      !Array.isArray(preimage.existingArtifactIds) || !Array.isArray(preimage.sources) ||
      !Array.isArray(preimage.supersessions) || typeof preimage.indexRevision !== 'string' ||
      exactScalars.encodeUtf8(preimage.indexRevision) === undefined) throw Error('invalid native import snapshot');
  let indexRevision = preimage.indexRevision;
  let artifactCount = count(preimage.artifactCount);
  let recordCount = count(preimage.recordCount);
  const retained = new Set(preimage.existingArtifactIds.map(artifactId));
  if (retained.size !== preimage.existingArtifactIds.length || BigInt(retained.size) > artifactCount) {
    throw Error('invalid native import artifact snapshot');
  }
  const associations = new Map<string, Set<string>>();
  for (const source of preimage.sources) {
    const key = path(source.relativePath);
    const ids = associations.get(key) ?? new Set();
    if (ids.has(artifactId(source.artifactId))) throw Error('duplicate native import source');
    ids.add(source.artifactId);
    associations.set(key, ids);
  }
  const edges = new Set<string>();
  for (const edge of preimage.supersessions) {
    const key = edgeKey(path(edge.relativePath), artifactId(edge.supersededArtifactId), artifactId(edge.supersedingArtifactId));
    if (edges.has(key)) throw Error('duplicate native import supersession');
    edges.add(key);
  }

  const candidates = input.map(candidate => ({ ...candidate, relativePath: path(candidate.relativePath) }))
    .sort((left, right) => exactScalars.compareStrings(left.relativePath, right.relativePath));
  const pending: PendingMutation[] = [];
  let imported = 0, duplicates = 0, ignored = 0, invalid = 0, supersessions = 0n;
  for (const candidate of candidates) {
    if (candidate.status === 'ignored') { ignored++; continue; }
    if (candidate.status === 'invalid') { invalid++; continue; }
    if (candidate.status !== 'indexed') throw Error('invalid native import classification');
    const { relativePath, artifactId: digest } = candidate;
    artifactId(digest);
    const records = count(candidate.recordCount);
    const present = retained.has(digest);
    if (present) {
      duplicates++;
    } else {
      retained.add(digest);
      imported++;
      artifactCount++;
      recordCount += records;
    }

    const known = associations.get(relativePath) ?? new Set<string>();
    const previous = [...known].filter(id => id !== digest).sort();
    const appendedSupersessions = previous.filter(id => {
      const key = edgeKey(relativePath, id, digest);
      if (edges.has(key)) return false;
      edges.add(key);
      return true;
    });
    pending.push({ relativePath, artifactId: digest, insertedRecordCount: present ? null : String(records),
      association: known.has(digest) ? 'touch' : 'insert',
      supersessionObservations: previous.length, appendedSupersessions });
    known.add(digest);
    associations.set(relativePath, known);
    supersessions += BigInt(previous.length);
  }
  count(String(artifactCount));
  count(String(recordCount));
  const mutations = [];
  for (const step of pending) {
    if (step.insertedRecordCount !== null) indexRevision = await revision(indexRevision + '\n' + step.artifactId, hash);
    mutations.push({ ...step, indexRevisionAfter: indexRevision });
  }

  const receipt = renderAgentDataImportReceipt({
    scanned: candidates.length, imported, duplicates, ignored, invalid,
    supersessions, artifactCount, recordCount, indexRevision,
  });
  return { mutations, receipt };
}
