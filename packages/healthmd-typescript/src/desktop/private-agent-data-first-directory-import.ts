import { dataFields } from './internal/native-query.js';
import { writeDesktopJson, type DesktopOutput } from './json.js';

const role = 'private_local_agent_data_first_directory_import';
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

/** A host binds an already completed native import. This port cannot start or modify the store. */
export interface NativeHostedFirstDirectoryImport {
  readonly role: typeof role;
  readonly storeId: string;
  readonly indexRevision: string;
  takeTerminalReceipt(): Promise<unknown>;
}

function checkSourceOrder(value: unknown): void {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      Object.getOwnPropertyDescriptor(value, 'length')?.value !== orderedSources.length || !Object.isFrozen(value) ||
      Reflect.ownKeys(value).length !== orderedSources.length + 1) throw Error();
  for (const [ordinal, [kind, artifactId]] of orderedSources.entries()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(ordinal));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !Object.isFrozen(descriptor.value)) throw Error();
    const source = dataFields(descriptor.value, ['ordinal', 'kind', 'artifactId']);
    if (source.ordinal !== ordinal || source.kind !== kind || source.artifactId !== artifactId) throw Error();
  }
}

async function readTerminal(value: unknown) {
  if (value === null || typeof value !== 'object' || !Object.isFrozen(value) ||
      consumed.has(value)) throw Error();
  const owner = dataFields(value, ['role', 'storeId', 'indexRevision', 'takeTerminalReceipt']);
  const { storeId, indexRevision, takeTerminalReceipt } = owner;
  if (owner.role !== role || typeof storeId !== 'string' || !nativeId.test(storeId) ||
      typeof indexRevision !== 'string' || !revision.test(indexRevision) ||
      typeof takeTerminalReceipt !== 'function') throw Error();
  consumed.add(value);
  const reply: unknown = Reflect.apply(takeTerminalReceipt, value, []);
  if (reply === null || typeof reply !== 'object' || Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) throw Error();
  const result: unknown = await Promise.prototype.then.call(reply);
  if (!Object.isFrozen(result)) throw Error();
  const terminal = dataFields(result, ['version', 'outcome', 'storeId', 'indexRevision',
    'auditedImportCount', 'sourceObservations', 'report']);
  if (terminal.version !== 1 || terminal.outcome !== 'completed_first_import' ||
      terminal.storeId !== storeId || terminal.indexRevision !== indexRevision ||
      terminal.auditedImportCount !== 1) throw Error();
  checkSourceOrder(terminal.sourceObservations);
  if (!Object.isFrozen(terminal.report)) throw Error();
  const report = dataFields(terminal.report, [...Object.keys(firstReport), 'index_revision']);
  if (report.index_revision !== indexRevision ||
      Object.entries(firstReport).some(([key, expected]) => report[key] !== expected)) throw Error();
  return { ...firstReport, index_revision: indexRevision };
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
