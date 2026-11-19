/** Installed test boundary for one native-owned retained generated-file response. */
export interface FixedCompletedGeneratedResumePort {
  readFixedCompletedGeneratedJob(): unknown;
}

const completed = Object.freeze({ version: 1, outcome: 'completed' } as const);

export class PrivateCompletedGeneratedResumeScope extends Error {
  constructor() {
    super('Private Android completed generated resume unavailable.');
    this.name = 'PrivateCompletedGeneratedResumeScope';
  }
}

function ownFrozenFields(value: unknown, keys: readonly string[]): readonly unknown[] {
  if (value === null || typeof value !== 'object') return [];
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      !Object.isFrozen(value) || Reflect.ownKeys(value).length !== keys.length) return [];
  const fields: unknown[] = [];
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (field === undefined || !Object.hasOwn(field, 'value')) return [];
    fields.push(field.value);
  }
  return fields;
}

/** The native launcher retains custody of the already completed receipt. */
export function readFixedCompletedGeneratedJob(
  port: FixedCompletedGeneratedResumePort,
): typeof completed {
  try {
    const [read] = ownFrozenFields(port, ['readFixedCompletedGeneratedJob']);
    if (typeof read === 'function') {
      const result: unknown = Reflect.apply(read, port, []);
      const [version, outcome] = ownFrozenFields(result, ['version', 'outcome']);
      if (version === 1 && outcome === 'completed') return completed;
    }
  } catch {
    // Native diagnostics are outside this fixed test result.
  }
  throw new PrivateCompletedGeneratedResumeScope();
}
