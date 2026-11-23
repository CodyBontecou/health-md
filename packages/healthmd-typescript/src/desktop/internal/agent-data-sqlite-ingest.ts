import { decodeAgentDataIngestManifest, type AgentDataIngestManifest } from '../../operations/agent-data-ingest-manifest.js';
import { deriveAgentDataSourceIndex } from '../../operations/agent-data-source-index.js';
import { sqliteSchemaVersion } from '../../operations/internal/agent-data-index-values.js';
import {
  migrateAgentDataSqlite, runSqliteWrite, sqliteColumn, type AgentDataSqliteConnection, type AgentDataSqliteIdentity,
} from './agent-data-sqlite-schema.js';
import { insertSqliteArtifact, sqliteArtifactExists, sqliteWriteTransaction, type SourceIndex } from './agent-data-sqlite-write.js';

const incomplete = 'the Agent Data ingest could not be completed';
type Rejection = 'manifest_incomplete' | 'transient' | 'truncated' | 'checksum_invalid';

/** The desktop host owns the input files or the already framed request body. */
export interface AgentDataSqliteUpload {
  readonly surface: 'local' | 'gateway';
  readonly sourceFormat: 'json' | 'ndjson' | 'unsupported';
  readManifest(): Promise<Uint8Array | undefined>;
  /** Report a known length mismatch without reading or allocating the file. */
  readArtifact(declaredBytes: number): Promise<Uint8Array | 'truncated' | undefined>;
}

function parseCoverage(text: string | null): unknown {
  try { return text === null ? [] : JSON.parse(text); } catch { return []; }
}

function partition(db: AgentDataSqliteConnection, ownerDate: string) {
  const row = db.prepare(`SELECT revision_id, completeness, covered_owner_dates,
    EXISTS(SELECT 1 FROM ingested_partitions WHERE owner_date = ? AND completeness = 'complete') AS complete_present,
    EXISTS(SELECT 1 FROM ingested_partitions WHERE owner_date = ? AND completeness = 'partial') AS partial_present
    FROM ingested_partitions WHERE owner_date = ?
    ORDER BY CASE completeness WHEN 'complete' THEN 0 ELSE 1 END, ingest_sequence DESC LIMIT 1`)
    .get(ownerDate, ownerDate, ownerDate);
  if (row === undefined) return;
  const revisionId = sqliteColumn(row, 'revision_id');
  const kind = sqliteColumn(row, 'completeness');
  const coverage = sqliteColumn(row, 'covered_owner_dates');
  if (typeof revisionId !== 'string' || typeof kind !== 'string' ||
      (coverage !== null && typeof coverage !== 'string')) throw Error(incomplete);
  return { owner_date: ownerDate,
    authoritative: { revision_id: revisionId, completeness: kind === 'complete' ? { type: 'complete' }
      : { type: 'partial', finalized: true, covered_owner_dates: parseCoverage(coverage) } },
    complete_revision_present: sqliteColumn(row, 'complete_present') === 1,
    partial_revision_present: sqliteColumn(row, 'partial_present') === 1,
  };
}

function acceptedPartition(db: AgentDataSqliteConnection, manifest: AgentDataIngestManifest) {
  const requested = partition(db, manifest.ownerDate);
  if (requested !== undefined) return requested;
  const owner = sqliteColumn(db.prepare('SELECT owner_date FROM ingested_partitions WHERE revision_id = ?')
    .get(manifest.sha256), 'owner_date');
  return typeof owner === 'string' ? partition(db, owner) : undefined;
}

function rejected(code: Rejection, view?: ReturnType<typeof partition>) {
  return { schema: 'healthmd.agent_ingest_response', schema_version: 1, outcome: 'rejected',
    rejection: { code }, ...(view === undefined ? {} : { partition: view }) };
}

async function indexUpload(
  manifest: AgentDataIngestManifest, bytes: Uint8Array, format: AgentDataSqliteUpload['sourceFormat'],
  identity: AgentDataSqliteIdentity, yieldToHost: () => Promise<void>,
): Promise<SourceIndex> {
  const relativePath = `ingest/${manifest.sha256}`;
  if (format === manifest.physicalFormat) {
    // Native recognizes by content independently of the manifest's declared family.
    const indexed = await deriveAgentDataSourceIndex(relativePath, format, bytes,
      async value => identity.sha256(value), yieldToHost);
    if (indexed.status === 'indexed') return indexed;
  }
  return { status: 'indexed', artifact: {
    artifact_id: manifest.sha256, relative_path: relativePath, byte_count_decimal: String(manifest.byteCount),
    physical_format: manifest.physicalFormat, media_type: manifest.mediaType,
    schemas: [{ schema: manifest.schema, schema_version_decimal: sqliteSchemaVersion(manifest.schemaVersion) }],
    capture_status: manifest.completeness.type, detail_levels: [], record_count_decimal: '0',
  }, records: [] };
}

function promote(
  db: AgentDataSqliteConnection, manifest: AgentDataIngestManifest, index: SourceIndex,
  bytes: Uint8Array, identity: AgentDataSqliteIdentity, now: () => string,
) {
  sqliteWriteTransaction(db, () => {
    if (!sqliteArtifactExists(db, manifest.sha256)) {
      insertSqliteArtifact(db, index, bytes, now(), value => identity.sha256(value));
    }
    const previous = partition(db, manifest.ownerDate)?.authoritative.revision_id;
    const { completeness } = manifest;
    const coverage = completeness.type === 'partial' ? JSON.stringify(completeness.covered_owner_dates) : null;
    const upsert = db.prepare(`INSERT INTO ingested_partitions (revision_id, owner_date, completeness, covered_owner_dates, byte_count, accepted_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(revision_id) DO UPDATE SET
        completeness = CASE WHEN excluded.completeness = 'complete' THEN 'complete' ELSE ingested_partitions.completeness END,
        covered_owner_dates = CASE WHEN excluded.completeness = 'partial' AND ingested_partitions.completeness = 'partial'
          THEN excluded.covered_owner_dates ELSE ingested_partitions.covered_owner_dates END`);
    runSqliteWrite(upsert, manifest.sha256, manifest.ownerDate, completeness.type, coverage, manifest.byteCount, now());
    const current = partition(db, manifest.ownerDate)?.authoritative.revision_id;
    if (previous !== undefined && current !== undefined && previous !== current) {
      runSqliteWrite(db.prepare(`INSERT OR IGNORE INTO supersessions
        (relative_path, superseded_artifact_id, superseding_artifact_id, observed_at) VALUES (?, ?, ?, ?)`),
      `ingest-partition:${manifest.ownerDate}`, previous, current, now());
    }
  });
}

async function readOwned(read: () => Promise<Uint8Array | 'truncated' | undefined>) {
  try {
    const bytes = await read();
    return bytes instanceof Uint8Array ? new Uint8Array(bytes) : bytes;
  } catch { return undefined; }
}

/** Execute local ingest or a framed gateway upload on a privately owned SQLite connection. */
export async function ingestAgentDataSqlite(
  db: AgentDataSqliteConnection, upload: AgentDataSqliteUpload, identity: AgentDataSqliteIdentity,
  now: () => string, yieldToHost: () => Promise<void>,
) {
  const { surface, sourceFormat } = upload;
  if (surface === 'local') migrateAgentDataSqlite(db, identity);
  const manifestBytes = await readOwned(() => upload.readManifest());
  if (!(manifestBytes instanceof Uint8Array)) return rejected('manifest_incomplete');
  const decoded = await decodeAgentDataIngestManifest(manifestBytes, surface, yieldToHost);
  if (decoded.status === 'rejected') return rejected(decoded.code);
  return ingestValidated(db, decoded.manifest, surface, sourceFormat,
    declared => upload.readArtifact(declared), identity, now, yieldToHost);
}

/** Store one upload whose gateway manifest and framing have already been admitted. */
export function ingestPreparedAgentDataSqliteGateway(
  db: AgentDataSqliteConnection, manifest: AgentDataIngestManifest, artifact: Uint8Array,
  identity: AgentDataSqliteIdentity, now: () => string, yieldToHost: () => Promise<void>,
) {
  return ingestValidated(db, manifest, 'gateway', manifest.physicalFormat,
    async () => artifact, identity, now, yieldToHost);
}

async function ingestValidated(
  db: AgentDataSqliteConnection, manifest: AgentDataIngestManifest, surface: AgentDataSqliteUpload['surface'],
  sourceFormat: AgentDataSqliteUpload['sourceFormat'], readArtifact: AgentDataSqliteUpload['readArtifact'],
  identity: AgentDataSqliteIdentity, now: () => string, yieldToHost: () => Promise<void>,
) {
  try {
    if (surface === 'gateway') migrateAgentDataSqlite(db, identity);
    const artifact = await readOwned(() => readArtifact(manifest.byteCount));
    const failure = artifact === 'truncated' ? 'truncated' : artifact === undefined ? 'transient' :
      artifact.length !== manifest.byteCount ? 'truncated' :
      identity.sha256(artifact) !== manifest.sha256 ? 'checksum_invalid' : undefined;
    if (failure !== undefined || !(artifact instanceof Uint8Array)) {
      return rejected(failure ?? 'transient', partition(db, manifest.ownerDate));
    }
    const indexed = await indexUpload(manifest, artifact, surface === 'gateway' ? manifest.physicalFormat : sourceFormat,
      identity, yieldToHost);
    promote(db, manifest, indexed, artifact, identity, now);
    const view = acceptedPartition(db, manifest);
    if (view === undefined) throw Error(incomplete);
    return { schema: 'healthmd.agent_ingest_response', schema_version: 1, outcome: 'accepted',
      stored: { byte_count: manifest.byteCount, completeness: manifest.completeness, revision_id: manifest.sha256 },
      partition: view };
  } catch {
    if (surface === 'gateway') return rejected('transient');
    throw Error(incomplete);
  }
}
