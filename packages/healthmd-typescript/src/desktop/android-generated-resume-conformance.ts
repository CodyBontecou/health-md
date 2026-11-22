/** Private admission for one native-owned generated-file confirmation recovery. */
export interface FixedAwaitingGeneratedResumePort {
  readFixedAwaitingGeneratedJob(): unknown;
  /** Native ownership and sealed-input revalidation remain inside this capability. */
  resumeFixedAwaitingGeneratedJob(): unknown;
}

const completed = Object.freeze({ version: 1, outcome: 'completed' } as const);

export class PrivateAndroidGeneratedResumeScope extends Error {
  constructor() {
    super('Private Android generated resume unavailable.');
    this.name = 'PrivateAndroidGeneratedResumeScope';
  }
}

function ownData(value: unknown, keys: readonly string[]): readonly unknown[] {
  if (typeof value !== 'object' || value === null) return [];
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return [];
  if (Reflect.ownKeys(value).length !== keys.length) return [];

  const fields: unknown[] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return [];
    fields.push(descriptor.value);
  }
  return fields;
}

/** Closed receipt transport bound, not a general generated-file size policy. */
function boundedReceiptBytes(value: unknown): boolean {
  if (typeof value !== 'string' || value.length < 1 || value.length > 5) return false;
  if (value[0] === '0') return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return value.length < 5 || value <= '65536';
}

function receiptDigest(value: unknown): boolean {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
}

type FixedWriteMode = 'append' | 'overwrite' | 'merge_markdown';

function hasAwaitingGeneratedFrontier(value: unknown, writeMode: FixedWriteMode): boolean {
  const [version, stage, jobVersion, jobId, product, policy, mode, partitions, bytes,
    schema, major, receipt] = ownData(value, [
    'version', 'stage', 'jobRecordVersion', 'jobId', 'productId', 'settingsPolicy',
    'writeMode', 'committedPartitions', 'committedBytes', 'artifactSchema',
    'artifactSchemaMajor', 'receipt',
  ]);
  const [receiptSchema, receiptVersion, receiptStatus, receiptBytes, receiptSha256] =
    ownData(receipt, ['schema', 'version', 'status', 'byteCount', 'sha256']);
  return version === 1 && stage === 'awaiting_peer_acknowledgement' && jobVersion === 2 &&
    jobId === '01234567-89ab-4cde-8012-3456789ac202' && product === 'generated_files_v1' &&
    policy === 'saved_device_settings' && mode === writeMode && partitions === 1 &&
    bytes === (writeMode === 'merge_markdown' ? '97' : '5') &&
    schema === 'healthmd.generated-files' && major === 1 &&
    receiptSchema === 'healthmd.android_direct_file_receipt' && receiptVersion === 1 &&
    receiptStatus === 'success' && boundedReceiptBytes(receiptBytes) && receiptDigest(receiptSha256) &&
    Object.isFrozen(value) && Object.isFrozen(receipt);
}

function resumeSealedFrontier(
  port: FixedAwaitingGeneratedResumePort,
  writeMode: FixedWriteMode,
): typeof completed {
  try {
    const [read, resume] = ownData(port, [
      'readFixedAwaitingGeneratedJob', 'resumeFixedAwaitingGeneratedJob',
    ]);
    if (
      typeof read === 'function' && typeof resume === 'function' && Object.isFrozen(port) &&
      hasAwaitingGeneratedFrontier(Reflect.apply(read, port, []), writeMode)
    ) {
      const value: unknown = Reflect.apply(resume, port, []);
      const [version, outcome] = ownData(value, ['version', 'outcome']);
      if (version === 1 && outcome === 'completed' && Object.isFrozen(value)) return completed;
    }
  } catch {
    // Native errors and private owner diagnostics never enter the portable result.
  }
  throw new PrivateAndroidGeneratedResumeScope();
}

/** Returns no native receipt bytes, paths, handles or credentials. */
export function resumeFixedAwaitingGeneratedJob(
  port: FixedAwaitingGeneratedResumePort,
): typeof completed {
  return resumeSealedFrontier(port, 'append');
}

/** Selected only by the private host built for the sealed overwrite fixture. */
export function resumeFixedAwaitingGeneratedOverwriteJob(
  port: FixedAwaitingGeneratedResumePort,
): typeof completed {
  return resumeSealedFrontier(port, 'overwrite');
}

/** Selected only by the private host built for the sealed historical Markdown merge fixture. */
export function resumeFixedAwaitingGeneratedMergeMarkdownJob(
  port: FixedAwaitingGeneratedResumePort,
): typeof completed {
  return resumeSealedFrontier(port, 'merge_markdown');
}

/** Private capability for the sealed post-install APPEND crash specimen. */
export interface FixedPostInstallGeneratedAppendResumePort {
  readonly frontier: unknown;
  /** Native revalidates and consumes the held recovery claim before acting. */
  resumeFixedPostInstallGeneratedAppendJob(): unknown;
}

const consumedPostInstallCallbacks = new WeakSet<object>();

function hasPostInstallAppendFrontier(value: unknown): boolean {
  const [version, stage, jobVersion, jobId, product, policy, mode, partitions, bytes,
    schema, major, receiptPresent] = ownData(value, [
    'version', 'stage', 'jobRecordVersion', 'jobId', 'productId', 'settingsPolicy',
    'writeMode', 'committedPartitions', 'committedBytes', 'artifactSchema',
    'artifactSchemaMajor', 'receiptPresent',
  ]);
  return version === 1 && stage === 'transferring' && jobVersion === 2 &&
    jobId === '01234567-89ab-4cde-8012-3456789ac202' && product === 'generated_files_v1' &&
    policy === 'saved_device_settings' && mode === 'append' && partitions === 1 && bytes === '5' &&
    schema === 'healthmd.generated-files' && major === 1 && receiptPresent === false &&
    Object.isFrozen(value);
}

/** The native owner retains the journal, authenticated confirmation and receipt. */
export function resumeFixedPostInstallGeneratedAppendJob(
  port: FixedPostInstallGeneratedAppendResumePort,
): typeof completed {
  try {
    const [frontier, resume] = ownData(port, ['frontier', 'resumeFixedPostInstallGeneratedAppendJob']);
    if (
      typeof resume === 'function' && Object.isFrozen(port) &&
      hasPostInstallAppendFrontier(frontier) && !consumedPostInstallCallbacks.has(resume)
    ) {
      consumedPostInstallCallbacks.add(resume);
      const result: unknown = Reflect.apply(resume, undefined, []);
      const [version, outcome] = ownData(result, ['version', 'outcome']);
      if (version === 1 && outcome === 'completed' && Object.isFrozen(result)) return completed;
    }
  } catch {
    // A spent callback cannot be retried after a native failure or invalid acknowledgement.
  }
  throw new PrivateAndroidGeneratedResumeScope();
}
