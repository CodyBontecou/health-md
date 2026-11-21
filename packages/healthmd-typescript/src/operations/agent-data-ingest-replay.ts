import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';

const maximumManifestBytes = 1_048_576;
const maximumArtifactBytes = 67_108_864n;

/** Private complete replay scope. The native owner opens the isolated existing DB first. */
export interface CompleteIngestReplayPorts {
  readManifest(): Promise<Uint8Array>;
  readArtifactByteCount(): Promise<string>;
  hashArtifact(): Promise<string>;
  promoteCompleteReplay(manifest: CompleteReplayManifest): Promise<CompleteReplaySnapshot>;
  yieldToHost(): Promise<void>;
}

/** Privately bound to a native scope with one finalized partial and already indexed complete bytes. */
interface CompleteOverPartialPorts extends Pick<
  CompleteIngestReplayPorts, 'readManifest' | 'readArtifactByteCount' | 'hashArtifact' | 'yieldToHost'
> {
  registerPreviouslyIndexedComplete(
    ownerDate: string, byteCountDecimal: string, sha256: string,
  ): Promise<CompleteReplaySnapshot>;
}

type ExistingCompletePartition = Pick<
  CompleteReplaySnapshot, 'ownerDate' | 'revisionId' | 'completeRevisionPresent' | 'partialRevisionPresent'
>;

interface ExistingPartitionIntegrityPorts extends Pick<
  CompleteIngestReplayPorts, 'readManifest' | 'readArtifactByteCount' | 'hashArtifact' | 'yieldToHost'
> {
  readExistingCompletePartition(ownerDate: string): Promise<ExistingCompletePartition>;
}

export interface CompleteReplayManifest {
  readonly ownerDate: string;
  readonly byteCountDecimal: string;
  readonly sha256: string;
}

export interface CompleteReplaySnapshot {
  readonly ownerDate: string;
  readonly revisionId: string;
  readonly byteCountDecimal: string;
  readonly completeRevisionPresent: boolean;
  readonly partialRevisionPresent: boolean;
}

class CompleteReplayFailure extends Error {
  constructor(readonly code: 'manifest_incomplete' | 'outside_scope' | 'artifact_unverified' | 'native_result_invalid') {
    super(code);
  }
}

function incomplete(): never {
  throw new CompleteReplayFailure('manifest_incomplete');
}

function unsigned(value: JsonValue | undefined): bigint {
  if (value?.kind !== 'number' || !/^(0|[1-9][0-9]{0,19})$/.test(value.lexeme)) incomplete();
  const result = BigInt(value.lexeme);
  if (result > 18_446_744_073_709_551_615n) incomplete();
  return result;
}

async function readManifest(ports: Pick<CompleteIngestReplayPorts, 'readManifest' | 'yieldToHost'>): Promise<CompleteReplayManifest> {
  const bytes = await ports.readManifest();
  const parsed = await losslessJson.parse(bytes, { maximumBytes: maximumManifestBytes, yieldToHost: () => ports.yieldToHost() });
  if (!parsed.ok || parsed.value.kind !== 'object') incomplete();

  // The incumbent first reads a serde_json::Value, which keeps the last value of
  // a repeated object member before deserializing the strict typed manifest.
  const fields = new Map(parsed.value.entries.map(({ key, value }) => [key, value]));
  const text = (key: string): string => {
    const value = fields.get(key);
    if (value?.kind !== 'string') incomplete();
    return value.value;
  };
  const allowed = ['schema', 'schema_version', 'artifact_kind', 'platform', 'artifact_schema',
    'artifact_schema_version', 'owner_date', 'physical_format', 'media_type', 'byte_count',
    'sha256', 'record_count', 'completeness'];
  if ([...fields.keys()].some(key => !allowed.includes(key))) incomplete();
  if (text('schema') !== 'healthmd.agent_data_ingest' || unsigned(fields.get('schema_version')) !== 1n) incomplete();
  const ownerDate = text('owner_date');
  const sha256 = text('sha256');
  const byteCount = unsigned(fields.get('byte_count'));
  if ((!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(ownerDate) || parseAgentDataStoredDate(ownerDate) === undefined) || !/^[a-f0-9]{64}$/.test(sha256) || byteCount === 0n || byteCount > maximumArtifactBytes) incomplete();
  const recordCount = fields.get('record_count');
  if (recordCount !== undefined && recordCount.kind !== 'null' && unsigned(recordCount) === 0n) incomplete();
  const completeness = fields.get('completeness');
  if (completeness?.kind !== 'object') incomplete();
  const shape = new Map(completeness.entries.map(({ key, value }) => [key, value]));
  const type = shape.get('type');
  if (type?.kind !== 'string') incomplete();
  if (type.value !== 'complete') throw new CompleteReplayFailure('outside_scope');
  if (shape.size !== 1) incomplete();

  const kind = text('artifact_kind'), platform = text('platform'), schema = text('artifact_schema');
  const version = unsigned(fields.get('artifact_schema_version'));
  const format = text('physical_format'), media = text('media_type');
  if (kind !== 'health_data_daily' || platform !== 'apple' || schema !== 'healthmd.health_data' ||
      version !== 8n || format !== 'json' || media !== 'application/json') {
    throw new CompleteReplayFailure('outside_scope');
  }
  return { ownerDate, byteCountDecimal: String(byteCount), sha256 };
}

/** Private Apple-v8 complete manifest and native-owned upload integrity gate. */
export async function verifyCompleteAgentDataUpload(
  ports: Pick<CompleteIngestReplayPorts, 'readManifest' | 'readArtifactByteCount' | 'hashArtifact' | 'yieldToHost'>,
): Promise<CompleteReplayManifest> {
  const manifest = await readManifest(ports);
  if (await ports.readArtifactByteCount() !== manifest.byteCountDecimal || await ports.hashArtifact() !== manifest.sha256) {
    throw new CompleteReplayFailure('artifact_unverified');
  }
  return manifest;
}

function completeAgentDataReceipt<PartialRevisionPresent extends boolean>(
  manifest: CompleteReplayManifest, state: CompleteReplaySnapshot, expectedPartialRevision: PartialRevisionPresent,
) {
  if (state.ownerDate !== manifest.ownerDate || state.revisionId !== manifest.sha256 ||
      state.byteCountDecimal !== manifest.byteCountDecimal || state.completeRevisionPresent !== true ||
      state.partialRevisionPresent !== expectedPartialRevision) {
    throw new CompleteReplayFailure('native_result_invalid');
  }
  return {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'accepted',
    stored: { byte_count: Number(BigInt(state.byteCountDecimal)), completeness: { type: 'complete' },
      revision_id: state.revisionId },
    partition: { owner_date: state.ownerDate, authoritative: { revision_id: state.revisionId,
      completeness: { type: 'complete' } }, complete_revision_present: state.completeRevisionPresent,
      partial_revision_present: expectedPartialRevision },
  };
}

export function completeAgentDataUploadReceipt(manifest: CompleteReplayManifest, state: CompleteReplaySnapshot) {
  return completeAgentDataReceipt(manifest, state, false);
}

/** Register the verified complete revision using native authority over the retained partial partition. */
export async function registerCompleteAgentDataOverPartial(ports: CompleteOverPartialPorts) {
  const { ownerDate, byteCountDecimal, sha256 } = await verifyCompleteAgentDataUpload(ports);
  const state = await ports.registerPreviouslyIndexedComplete(ownerDate, byteCountDecimal, sha256);
  return completeAgentDataReceipt({ ownerDate, byteCountDecimal, sha256 }, state, true);
}

/** Pure orchestration over narrowly bound native read and transaction capabilities. */
export async function replayCompleteAgentDataUpload(ports: CompleteIngestReplayPorts) {
  const manifest = await verifyCompleteAgentDataUpload(ports);
  const state = await ports.promoteCompleteReplay(manifest);
  return completeAgentDataUploadReceipt(manifest, state);
}

/** Closed manifest-verified checksum rejection operation. Only the prepared native read facts are exposed. */
export async function rejectCompleteAgentDataChecksum(
  ports: Pick<CompleteIngestReplayPorts, 'readManifest' | 'readArtifactByteCount' | 'hashArtifact' | 'yieldToHost'>,
) {
  const manifest = await readManifest(ports);
  if (await ports.readArtifactByteCount() !== manifest.byteCountDecimal) {
    throw new CompleteReplayFailure('artifact_unverified');
  }
  const digest = await ports.hashArtifact();
  if (!/^[0-9a-f]{64}$/.test(digest) || digest === manifest.sha256) {
    throw new CompleteReplayFailure('outside_scope');
  }
  return {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'rejected',
    rejection: { code: 'checksum_invalid' },
  };
}

/** Private complete upload refusal over one existing native-owned complete partition. */
export async function rejectExistingPartitionAgentDataIntegrity(ports: ExistingPartitionIntegrityPorts) {
  const manifest = await readManifest(ports);
  const actualCount = await ports.readArtifactByteCount();
  if (typeof actualCount !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(actualCount) ||
      BigInt(actualCount) > 18_446_744_073_709_551_615n) {
    throw new CompleteReplayFailure('artifact_unverified');
  }
  let code: 'truncated' | 'checksum_invalid' = 'truncated';
  if (actualCount === manifest.byteCountDecimal) {
    const digest = await ports.hashArtifact();
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new CompleteReplayFailure('artifact_unverified');
    }
    if (digest === manifest.sha256) throw new CompleteReplayFailure('outside_scope');
    code = 'checksum_invalid';
  }

  const partition = await ports.readExistingCompletePartition(manifest.ownerDate);
  if (typeof partition !== 'object' || partition === null || !Object.isFrozen(partition)) {
    throw new CompleteReplayFailure('native_result_invalid');
  }
  const fields = Object.getOwnPropertyDescriptors(partition);
  const revisionId = fields.revisionId?.value;
  if (Reflect.ownKeys(fields).length !== 4 || fields.ownerDate?.value !== manifest.ownerDate ||
      typeof revisionId !== 'string' || !/^[a-f0-9]{64}$/.test(revisionId) ||
      fields.completeRevisionPresent?.value !== true || fields.partialRevisionPresent?.value !== false) {
    throw new CompleteReplayFailure('native_result_invalid');
  }
  return {
    schema: 'healthmd.agent_ingest_response',
    schema_version: 1,
    outcome: 'rejected',
    partition: {
      owner_date: manifest.ownerDate,
      authoritative: { revision_id: revisionId, completeness: { type: 'complete' } },
      complete_revision_present: true,
      partial_revision_present: false,
    },
    rejection: { code },
  };
}
