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
