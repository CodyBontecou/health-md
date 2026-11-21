import { dataFields } from './internal/native-query.js';
import { writeDesktopJson, type DesktopOutput } from './json.js';

const scannedFileCount = 6;
const invalidOrdinal = 2;
const artifactCount = 5;
const recordCount = 8;
const digest = /^[0-9a-f]{64}$/u;
const usedCapabilities = new WeakSet<object>();

type FailureCode = 'outside_scope' | 'native_unavailable' | 'audit_rolled_back' | 'audit_outcome_unknown';

export class PrivateDuplicateDirectoryImportFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'PrivateDuplicateDirectoryImportFailure';
  }
}

interface SourceObservation {
  readonly ordinal: number;
  readonly artifactId: string;
}

export interface PreparedDuplicateDirectoryAudit {
  readonly schemaVersion: 1;
  readonly indexRevision: string;
  readonly auditedImportCount: 1;
  readonly scannedFileCount: 6;
  readonly invalidOrdinal: 2;
  readonly observations: readonly SourceObservation[];
}

/** One native-owned store/source pair. The owner alone binds the ordinals and consumes the audit authority. */
export interface NativeDuplicateDirectoryImport {
  readonly schema: 'healthmd.native_duplicate_directory_import';
  readonly schemaVersion: 1;
  readImportState(): Promise<unknown>;
  classifySource(ordinal: number): Promise<unknown>;
  lookupDuplicate(ordinal: number): Promise<unknown>;
  readSourceObservation(ordinal: number): Promise<unknown>;
  /**
   * Reverify the sealed store and candidate bytes under the owned transaction before any write.
   * Insert and finish one audit with only the admitted existing source observations between them.
   */
  commitDuplicateAudit(prepared: PreparedDuplicateDirectoryAudit): Promise<unknown>;
}

function refuse(code: FailureCode): never {
  throw new PrivateDuplicateDirectoryImportFailure(code);
}

const methods = [
  'readImportState', 'classifySource', 'lookupDuplicate', 'readSourceObservation', 'commitDuplicateAudit',
] as const;
type Method = typeof methods[number];

function bind(capability: NativeDuplicateDirectoryImport) {
  const scope = dataFields(capability, ['schema', 'schemaVersion', ...methods]);
  if (!Object.isFrozen(capability) || scope.schema !== 'healthmd.native_duplicate_directory_import' ||
      scope.schemaVersion !== 1 || methods.some(method => typeof scope[method] !== 'function') ||
      usedCapabilities.has(capability)) refuse('outside_scope');
  usedCapabilities.add(capability);
  return (method: Method, ...parameters: readonly (number | PreparedDuplicateDirectoryAudit)[]): unknown =>
    Reflect.apply(scope[method] as (...input: unknown[]) => unknown, capability, parameters);
}

function dto(value: unknown, ...keys: string[]): Record<string, unknown> {
  const fields = dataFields(value, ['version', ...keys]);
  if (fields.version !== 1) refuse('outside_scope');
  return fields;
}

async function prepare(call: ReturnType<typeof bind>): Promise<PreparedDuplicateDirectoryAudit> {
  const state = dto(await call('readImportState'), 'databaseSchemaVersion', 'auditedImportCount',
    'scannedFileCount', 'artifactCount', 'recordCount', 'indexRevision');
  const indexRevision = state.indexRevision;
  if (state.databaseSchemaVersion !== 2 || state.auditedImportCount !== 1 ||
      state.scannedFileCount !== scannedFileCount || state.artifactCount !== artifactCount ||
      state.recordCount !== recordCount || typeof indexRevision !== 'string' || !digest.test(indexRevision)) {
    refuse('outside_scope');
  }
  const observations: SourceObservation[] = [];
  const artifactIds = new Set<string>();
  for (let ordinal = 0; ordinal < scannedFileCount; ordinal++) {
    const classification = dto(await call('classifySource', ordinal), 'ordinal', 'kind', 'artifactId');
    if (classification.ordinal !== ordinal) refuse('outside_scope');
    if (ordinal === invalidOrdinal) {
      if (classification.kind !== 'invalid' || classification.artifactId !== null) refuse('outside_scope');
      continue;
    }
    const artifactId = classification.artifactId;
    if (classification.kind !== 'recognized' || typeof artifactId !== 'string' ||
        !digest.test(artifactId) || artifactIds.has(artifactId)) refuse('outside_scope');
    const existing = dto(await call('lookupDuplicate', ordinal), 'ordinal', 'artifactId', 'present');
    if (existing.ordinal !== ordinal || existing.artifactId !== artifactId || existing.present !== true) refuse('outside_scope');
    const source = dto(await call('readSourceObservation', ordinal), 'ordinal', 'artifactId', 'associated', 'supersessions');
    if (source.ordinal !== ordinal || source.artifactId !== artifactId ||
        source.associated !== true || source.supersessions !== 0) refuse('outside_scope');
    artifactIds.add(artifactId);
    observations.push(Object.freeze({ ordinal, artifactId }));
  }
  if (observations.length !== artifactCount) refuse('outside_scope');
  return Object.freeze({ schemaVersion: 1, indexRevision, auditedImportCount: 1, scannedFileCount,
    invalidOrdinal, observations: Object.freeze(observations) });
}

function committedAudit(value: unknown, prepared: PreparedDuplicateDirectoryAudit) {
  const result = dto(value, 'outcome', 'auditedImportCount', 'observedSourceCount', 'artifactCount', 'recordCount', 'indexRevision');
  if (result.outcome === 'rolled_back' && result.auditedImportCount === null &&
      result.observedSourceCount === null && result.artifactCount === null &&
      result.recordCount === null && result.indexRevision === null) refuse('audit_rolled_back');
  if (result.outcome !== 'committed' || result.auditedImportCount !== prepared.auditedImportCount + 1 ||
      result.observedSourceCount !== prepared.observations.length || result.artifactCount !== artifactCount ||
      result.recordCount !== recordCount || result.indexRevision !== prepared.indexRevision) {
    refuse('audit_outcome_unknown');
  }
}

/** Closed duplicate-only coordinator. Native mutation occurs once, after every read-only admission check. */
export async function executePrivateDuplicateDirectoryImport(capability: NativeDuplicateDirectoryImport) {
  let call: ReturnType<typeof bind>;
  let prepared: PreparedDuplicateDirectoryAudit;
  try {
    call = bind(capability);
    prepared = await prepare(call);
  } catch (error) {
    if (error instanceof PrivateDuplicateDirectoryImportFailure && error.code === 'outside_scope') throw error;
    return refuse('native_unavailable');
  }
  let committed: unknown;
  try {
    committed = await call('commitDuplicateAudit', prepared);
  } catch {
    return refuse('audit_outcome_unknown');
  }
  try {
    committedAudit(committed, prepared);
  } catch (error) {
    if (error instanceof PrivateDuplicateDirectoryImportFailure && error.code === 'audit_rolled_back') throw error;
    return refuse('audit_outcome_unknown');
  }
  return Object.freeze({
    schema: 'healthmd.agent_data_import',
    schema_version: 1,
    status: 'success',
    database_schema_version: 2,
    scanned_file_count: prepared.scannedFileCount,
    imported_artifact_count: 0,
    duplicate_artifact_count: prepared.observations.length,
    ignored_file_count: 0,
    invalid_file_count: prepared.scannedFileCount - prepared.observations.length,
    supersession_observation_count: 0,
    artifact_count: artifactCount,
    record_count: recordCount,
    index_revision: prepared.indexRevision,
    non_destructive: true,
  });
}

/** The host validates the physical database/source pair before offering a native lease. */
export interface NativeHostedDuplicateDirectoryImport {
  readonly role: 'private_local_agent_data_duplicate_directory_import';
  take(): Promise<Readonly<{
    audit: NativeDuplicateDirectoryImport;
    close(): Promise<void>;
  }>>;
}

const hostedUnavailable = 'healthmd: private native Agent Data duplicate import unavailable\n';
const hostedUnknown = 'healthmd: private native Agent Data duplicate import outcome unknown\n';
const usedHostedCapabilities = new WeakSet<object>();

export async function runBoundDuplicateDirectoryImport(value: unknown, output: DesktopOutput): Promise<0 | 1> {
  let lease: object;
  let close: () => Promise<void>;
  let audit: NativeDuplicateDirectoryImport;
  try {
    if (value === null || typeof value !== 'object') throw Error();
    const marker = dataFields(value, ['role', 'take']);
    if (!Object.isFrozen(value) || marker.role !== 'private_local_agent_data_duplicate_directory_import' ||
        typeof marker.take !== 'function' || usedHostedCapabilities.has(value)) throw Error();
    usedHostedCapabilities.add(value);
    lease = await Reflect.apply(marker.take, value, []);
    const offered = dataFields(lease, ['audit', 'close']);
    if (!Object.isFrozen(lease) || typeof offered.close !== 'function') throw Error();
    close = offered.close as () => Promise<void>;
    audit = offered.audit as NativeDuplicateDirectoryImport;
  } catch {
    output.stderr.write(hostedUnavailable);
    return 1;
  }
  let receipt: Awaited<ReturnType<typeof executePrivateDuplicateDirectoryImport>> | undefined;
  let errorText = hostedUnavailable;
  try {
    receipt = await executePrivateDuplicateDirectoryImport(audit);
  } catch (error) {
    if (error instanceof PrivateDuplicateDirectoryImportFailure) {
      if (error.code === 'audit_rolled_back') errorText = 'audit_rolled_back\n';
      if (error.code === 'audit_outcome_unknown') errorText = hostedUnknown;
    }
  }
  try {
    await Reflect.apply(close, lease, []);
  } catch {
    output.stderr.write(hostedUnknown);
    return 1;
  }
  if (receipt === undefined) {
    output.stderr.write(errorText);
    return 1;
  }
  writeDesktopJson(receipt, output);
  return 0;
}
