/** Private adapter for one retained Android raw resume. */
export interface FixedAndroidRawResumePort {
  /** Completes synchronously after the retained native owner stages the result. */
  resumeFixedAndroidRawJob(): unknown;
}

const completed = Object.freeze({ version: 1, outcome: 'completed' } as const);

export class PrivateAndroidRawResumeScope extends Error {
  constructor() {
    super('Private Android raw resume unavailable.');
    this.name = 'PrivateAndroidRawResumeScope';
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

export function resumeFixedAndroidRawJob(port: FixedAndroidRawResumePort): typeof completed {
  try {
    const [resume] = ownData(port, ['resumeFixedAndroidRawJob']);
    if (typeof resume === 'function') {
      const value: unknown = Reflect.apply(resume, port, []);
      const [version, outcome] = ownData(value, ['version', 'outcome']);
      if (version === 1 && outcome === 'completed') return completed;
    }
  } catch {
    // Keep native diagnostics inside the retained host.
  }
  throw new PrivateAndroidRawResumeScope();
}

/** Private native capabilities for one previously interrupted Android raw job. */
export interface FixedInterruptedAndroidRawResumePort {
  readFixedInterruptedAndroidRawJob(): unknown;
  /** Revalidates the current durable job before resuming it. */
  resumeFixedInterruptedAndroidRawJob(): unknown;
}

function hasPausedRawFrontier(value: unknown): boolean {
  const [version, stage, partitions, bytes, jobVersion, product, format, schema, major] =
    ownData(value, [
      'version', 'stage', 'committedPartitions', 'committedBytes', 'jobRecordVersion',
      'productId', 'format', 'artifactSchema', 'artifactSchemaMajor',
    ]);
  return version === 1 && stage === 'paused' && partitions === 1 && bytes === '621' &&
    jobVersion === 2 && product === 'android_provider_native_snapshot_v1' && format === 'json' &&
    schema === 'healthmd.raw-snapshot' && major === 1 && Object.isFrozen(value);
}

export function resumeFixedInterruptedAndroidRawJob(
  port: FixedInterruptedAndroidRawResumePort,
): typeof completed {
  try {
    const [read, resume] = ownData(port, [
      'readFixedInterruptedAndroidRawJob', 'resumeFixedInterruptedAndroidRawJob',
    ]);
    if (
      typeof read === 'function' && typeof resume === 'function' &&
      hasPausedRawFrontier(Reflect.apply(read, port, []))
    ) {
      const value: unknown = Reflect.apply(resume, port, []);
      const [version, outcome] = ownData(value, ['version', 'outcome']);
      if (version === 1 && outcome === 'completed' && Object.isFrozen(value)) return completed;
    }
  } catch {
    // Keep native diagnostics inside the retained host.
  }
  throw new PrivateAndroidRawResumeScope();
}
