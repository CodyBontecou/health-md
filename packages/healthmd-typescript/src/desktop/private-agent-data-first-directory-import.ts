import { dataFields } from './internal/native-query.js';
import { writeDesktopJson, type DesktopOutput } from './json.js';

const role = 'private_local_agent_data_first_directory_import';
const retryRole = 'private_local_agent_data_directory_import_retry';
const invalidOnlyRole = 'private_local_agent_data_invalid_only_directory_import';
const excludedOnlyRole = 'private_local_agent_data_excluded_only_directory_import';
const unavailable = 'healthmd: private native Agent Data first directory import unavailable\n';
const consumed = new WeakSet<object>();
const nativeId = /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/u;
const revision = /^[0-9a-f]{64}$/u;

// The ordinals refer to the held seven-file corpus before extension filtering.
// No path or artifact bytes enter the hosted route.
const orderedSources = [
  ['recognized', '8db65925e657eed2bf64d3744f03669e2b6edb3fe4bd8e204eb83c8c36afaa14'],
  ['recognized', '308de84a61c3a13498ce16d03db7706bdf062215cc46701c2e94385c16c5bdc9'],
  ['invalid', null],
  ['recognized', 'dbe7e7aa8c5b3a3f4909f4cbfc4640c5d0e2f3757a44ab4487877badf4b64879'],
  ['excluded_unsupported', null],
  ['recognized', '629bd290973be9d6e85fb028178359605f15ee8aeb9aef6eea1f2e62eaca4196'],
  ['recognized', 'c824a477d3bec7bcb1b0d6e3bf4ebec11f6262a26bf2237797188471ec8f4ddb'],
] as const;

const invalidOnlySources = [
  ['invalid', null],
  ['excluded_unsupported', null],
] as const;
const excludedOnlySources = [['excluded_unsupported', null]] as const;

const firstReport = {
  artifact_count: 5,
  database_schema_version: 2,
  duplicate_artifact_count: 0,
  ignored_file_count: 0,
  imported_artifact_count: 5,
  invalid_file_count: 1,
  non_destructive: true,
  record_count: 8,
  scanned_file_count: 6,
  schema: 'healthmd.agent_data_import',
  schema_version: 1,
  status: 'success',
  supersession_observation_count: 0,
} as const;
const retryReport = { ...firstReport, duplicate_artifact_count: 1, imported_artifact_count: 4 } as const;
const invalidOnlyReport = {
  ...firstReport, artifact_count: 0, imported_artifact_count: 0, record_count: 0, scanned_file_count: 1,
} as const;
const excludedOnlyReport = { ...invalidOnlyReport, invalid_file_count: 0, scanned_file_count: 0 } as const;

/** A host binds an already completed native import. This port cannot start or modify the store. */
export interface NativeHostedFirstDirectoryImport {
  readonly role: typeof role;
  readonly storeId: string;
  readonly indexRevision: string;
  takeTerminalReceipt(): Promise<unknown>;
}

export type NativeHostedDirectoryImport = NativeHostedFirstDirectoryImport | {
  readonly role: typeof retryRole;
  readonly storeId: string;
  readonly indexRevision: string;
  readonly interruptedIndexRevision: string;
  takeTerminalReceipt(): Promise<unknown>;
} | {
  readonly role: typeof invalidOnlyRole | typeof excludedOnlyRole;
  readonly storeId: string;
  readonly indexRevision: string;
  readonly initialIndexRevision: string;
  takeTerminalReceipt(): Promise<unknown>;
};

function checkSourceOrder(value: unknown, sources: readonly (readonly [string, string | null])[]): void {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertyDescriptor(value, 'length')?.value !== sources.length || !Object.isFrozen(value) ||
      Reflect.ownKeys(value).length !== sources.length + 1) throw Error();
  for (const [ordinal, [kind, artifactId]] of sources.entries()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(ordinal));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !Object.isFrozen(descriptor.value)) throw Error();
    const source = dataFields(descriptor.value, ['ordinal', 'kind', 'artifactId']);
    if (source.ordinal !== ordinal || source.kind !== kind || source.artifactId !== artifactId) throw Error();
  }
}

async function readTerminal(value: unknown) {
  if (value === null || typeof value !== 'object' || !Object.isFrozen(value) ||
      consumed.has(value)) throw Error();
  const offeredRole = Object.getOwnPropertyDescriptor(value, 'role');
  if (!offeredRole || !Object.hasOwn(offeredRole, 'value')) throw Error();
  const retry = offeredRole.value === retryRole;
  const invalidOnly = offeredRole.value === invalidOnlyRole;
  const excludedOnly = offeredRole.value === excludedOnlyRole;
  const emptyContent = invalidOnly || excludedOnly;
  if (!retry && !emptyContent && offeredRole.value !== role) throw Error();
  const ownerKeys = ['role', 'storeId', 'indexRevision', 'takeTerminalReceipt'];
  if (retry) ownerKeys.push('interruptedIndexRevision');
  if (emptyContent) ownerKeys.push('initialIndexRevision');
  const owner = dataFields(value, ownerKeys);
  const { storeId, indexRevision, initialIndexRevision, interruptedIndexRevision, takeTerminalReceipt } = owner;
  if (owner.role !== offeredRole.value || typeof storeId !== 'string' || !nativeId.test(storeId) ||
      typeof indexRevision !== 'string' || !revision.test(indexRevision) ||
      typeof takeTerminalReceipt !== 'function' ||
      (retry && (typeof interruptedIndexRevision !== 'string' || !revision.test(interruptedIndexRevision) ||
        interruptedIndexRevision === indexRevision)) ||
      (emptyContent && initialIndexRevision !== indexRevision) ||
      (excludedOnly && (storeId.length !== 32 || indexRevision.length !== 64))) throw Error();
  consumed.add(value);
  const reply: unknown = Reflect.apply(takeTerminalReceipt, value, []);
  if (reply === null || typeof reply !== 'object' || Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) throw Error();
  const result: unknown = await Promise.prototype.then.call(reply);
  if (!Object.isFrozen(result)) throw Error();
  const terminalKeys = ['version', 'outcome', 'storeId', 'indexRevision',
    'auditedImportCount', 'sourceObservations', 'report'];
  if (retry) terminalKeys.push('interruptedIndexRevision', 'firstCommittedArtifactId', 'abandonedAuditCount');
  if (emptyContent) terminalKeys.push('initialIndexRevision');
  const terminal = dataFields(result, terminalKeys);
  const outcome = excludedOnly ? 'completed_excluded_only_first_import'
    : invalidOnly ? 'completed_invalid_only_first_import'
    : retry ? 'completed_retry_after_interruption' : 'completed_first_import';
  if (terminal.version !== 1 || terminal.outcome !== outcome ||
      terminal.storeId !== storeId || terminal.indexRevision !== indexRevision ||
      terminal.auditedImportCount !== (retry ? 2 : 1)) throw Error();
  if (retry && (terminal.interruptedIndexRevision !== interruptedIndexRevision ||
      terminal.firstCommittedArtifactId !== orderedSources[0][1] || terminal.abandonedAuditCount !== 1)) throw Error();
  if (emptyContent && terminal.initialIndexRevision !== initialIndexRevision) throw Error();
  checkSourceOrder(terminal.sourceObservations,
    excludedOnly ? excludedOnlySources : invalidOnly ? invalidOnlySources : orderedSources);
  if (!Object.isFrozen(terminal.report)) throw Error();
  const expectedReport = excludedOnly ? excludedOnlyReport : invalidOnly ? invalidOnlyReport : retry ? retryReport : firstReport;
  const report = dataFields(terminal.report, [...Object.keys(expectedReport), 'index_revision']);
  if (report.index_revision !== indexRevision ||
      Object.entries(expectedReport).some(([key, expected]) => report[key] !== expected)) throw Error();
  return { ...expectedReport, index_revision: indexRevision };
}

export async function runBoundFirstDirectoryImport(value: unknown, output: DesktopOutput): Promise<0 | 1> {
  let report: Awaited<ReturnType<typeof readTerminal>>;
  try {
    report = await readTerminal(value);
  } catch {
    output.stderr.write(unavailable);
    return 1;
  }
  writeDesktopJson(report, output);
  return 0;
}

const invalidOnlyRetry = {
  role: 'private_local_agent_data_invalid_only_directory_import_retry',
  outcome: 'completed_invalid_only_retry_after_closed_output',
  auditCounts: { scannedFileCount: 1, importedCount: 0, duplicateCount: 0, ignoredCount: 0, invalidCount: 1 },
  sources: invalidOnlySources,
  report: invalidOnlyReport,
} as const;
const excludedOnlyRetry = {
  role: 'private_local_agent_data_excluded_only_directory_import_retry',
  outcome: 'completed_excluded_only_retry_after_closed_output',
  auditCounts: { scannedFileCount: 0, importedCount: 0, duplicateCount: 0, ignoredCount: 0, invalidCount: 0 },
  sources: excludedOnlySources,
  report: excludedOnlyReport,
} as const;
type DirectoryRetry = typeof invalidOnlyRetry | typeof excludedOnlyRetry;
const settlementFields = ['storeId', 'indexRevision', 'initialIndexRevision', 'auditedImportCount', 'closedOutput', 'retry'];

interface NativeFinishedDirectoryAudit<Count extends 0 | 1> {
  readonly storeId: string;
  readonly indexRevision: string;
  readonly finished: true;
  readonly scannedFileCount: Count;
  readonly importedCount: 0;
  readonly duplicateCount: 0;
  readonly ignoredCount: 0;
  readonly invalidCount: Count;
}

/** Native holds the same SQLite owner and scoped source files across both settled audits. */
interface NativeHostedEmptyDirectoryRetry<Policy extends DirectoryRetry> {
  readonly role: Policy['role'];
  readonly outcome: Policy['outcome'];
  readonly storeId: string;
  readonly indexRevision: string;
  readonly initialIndexRevision: string;
  readonly auditedImportCount: 2;
  readonly closedOutput: NativeFinishedDirectoryAudit<Policy['auditCounts']['scannedFileCount']> & {
    readonly importId: 1;
    readonly exitCode: 1;
    readonly deliveredStdoutBytes: 0;
  };
  readonly retry: NativeFinishedDirectoryAudit<Policy['auditCounts']['scannedFileCount']> & { readonly importId: 2 };
  takeTerminalReceipt(): Promise<unknown>;
}

export type NativeHostedInvalidOnlyDirectoryRetry = NativeHostedEmptyDirectoryRetry<typeof invalidOnlyRetry>;
export type NativeHostedExcludedOnlyDirectoryRetry = NativeHostedEmptyDirectoryRetry<typeof excludedOnlyRetry>;

function checkDirectoryRetrySettlement(value: Record<string, unknown>, counts: DirectoryRetry['auditCounts']) {
  const { storeId, indexRevision, initialIndexRevision, closedOutput, retry } = value;
  if (typeof storeId !== 'string' || storeId.length !== 32 || !nativeId.test(storeId) ||
      typeof indexRevision !== 'string' || indexRevision.length !== 64 || !revision.test(indexRevision) ||
      initialIndexRevision !== indexRevision ||
      value.auditedImportCount !== 2 || !Object.isFrozen(closedOutput) || !Object.isFrozen(retry)) throw Error();
  const auditFields = ['storeId', 'indexRevision', 'finished', 'importId', ...Object.keys(counts)];
  const first = dataFields(closedOutput, [...auditFields, 'exitCode', 'deliveredStdoutBytes']);
  const second = dataFields(retry, auditFields);
  if (first.importId !== 1 || first.exitCode !== 1 || first.deliveredStdoutBytes !== 0 || second.importId !== 2) throw Error();
  for (const audit of [first, second]) {
    if (audit.storeId !== storeId || audit.indexRevision !== indexRevision || audit.finished !== true ||
        Object.entries(counts).some(([key, count]) => audit[key] !== count)) throw Error();
  }
  return { storeId, indexRevision };
}

async function readDirectoryRetry(value: unknown, policy: DirectoryRetry) {
  if (value === null || typeof value !== 'object' || !Object.isFrozen(value) || consumed.has(value)) throw Error();
  const owner = dataFields(value, ['role', 'outcome', ...settlementFields, 'takeTerminalReceipt']);
  if (owner.role !== policy.role || owner.outcome !== policy.outcome ||
      typeof owner.takeTerminalReceipt !== 'function') throw Error();
  const { storeId, indexRevision } = checkDirectoryRetrySettlement(owner, policy.auditCounts);
  consumed.add(value);
  const reply: unknown = Reflect.apply(owner.takeTerminalReceipt, value, []);
  if (reply === null || typeof reply !== 'object' || Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) throw Error();
  const result: unknown = await Promise.prototype.then.call(reply);
  if (!Object.isFrozen(result)) throw Error();
  const terminal = dataFields(result, ['version', 'outcome', ...settlementFields, 'sourceObservations', 'report']);
  if (terminal.version !== 1 || terminal.outcome !== policy.outcome ||
      terminal.storeId !== storeId || terminal.indexRevision !== indexRevision) throw Error();
  checkDirectoryRetrySettlement(terminal, policy.auditCounts);
  checkSourceOrder(terminal.sourceObservations, policy.sources);
  if (!Object.isFrozen(terminal.report)) throw Error();
  const report = dataFields(terminal.report, [...Object.keys(policy.report), 'index_revision']);
  if (report.index_revision !== indexRevision ||
      Object.entries(policy.report).some(([key, expected]) => report[key] !== expected)) throw Error();
  return { ...policy.report, index_revision: indexRevision };
}

async function runBoundDirectoryRetry(value: unknown, output: DesktopOutput, policy: DirectoryRetry): Promise<0 | 1> {
  let report: Awaited<ReturnType<typeof readDirectoryRetry>>;
  try {
    report = await readDirectoryRetry(value, policy);
  } catch {
    output.stderr.write(unavailable);
    return 1;
  }
  writeDesktopJson(report, output);
  return 0;
}

export function runBoundInvalidOnlyDirectoryRetry(value: unknown, output: DesktopOutput): Promise<0 | 1> {
  return runBoundDirectoryRetry(value, output, invalidOnlyRetry);
}

export function runBoundExcludedOnlyDirectoryRetry(value: unknown, output: DesktopOutput): Promise<0 | 1> {
  return runBoundDirectoryRetry(value, output, excludedOnlyRetry);
}
