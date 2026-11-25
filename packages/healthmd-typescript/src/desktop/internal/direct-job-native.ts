export interface BoundJobCommand {
  readonly argv: readonly string[];
  readonly jobId: string;
}

export function ownData(value: unknown, keys: readonly string[]): readonly unknown[] {
  if (value === null || typeof value !== 'object') throw new TypeError();
  const prototype = Object.getPrototypeOf(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Reflect.ownKeys(value).length !== keys.length) throw new TypeError();
  return keys.map(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !Object.hasOwn(field, 'value')) throw new TypeError();
    return field.value;
  });
}

export async function nativeReply(read: unknown, owner: unknown): Promise<unknown> {
  if (typeof read !== 'function') throw new TypeError();
  const reply = Reflect.apply(read, owner, []);
  // Only an unmodified same-realm Promise can carry the native view.
  if (reply === null || typeof reply !== 'object' ||
      Object.getPrototypeOf(reply) !== Promise.prototype ||
      Object.hasOwn(reply, 'then') || Object.hasOwn(reply, 'constructor')) {
    throw new TypeError();
  }
  return Promise.prototype.then.call(reply);
}

// Only the native host knows the already bound operation and its output authority.
export async function readBoundCommandResult(
  capabilities: object, key: string, schema: string, method: string,
  request: { readonly argv: readonly string[]; readonly jobId?: string },
): Promise<{ readonly view: unknown } | undefined> {
  const binding = Object.getOwnPropertyDescriptor(capabilities, key);
  if (!binding) return;
  if (!Object.hasOwn(binding, 'value')) throw new TypeError();
  const owner: unknown = binding.value;
  if (owner === undefined) return;
  const [nativeSchema, version, nativeArgv, read, nativeJob] = ownData(owner, [
    'schema', 'schemaVersion', 'argv', method, ...(request.jobId === undefined ? [] : ['jobId']),
  ]);
  if (!Object.isFrozen(owner) || nativeSchema !== schema || version !== 1 ||
      nativeJob !== request.jobId || typeof read !== 'function' || !Array.isArray(nativeArgv) ||
      !Object.isFrozen(nativeArgv) || nativeArgv.length !== request.argv.length ||
      request.argv.some((word, index) => Object.getOwnPropertyDescriptor(nativeArgv, index)?.value !== word)) {
    throw new TypeError();
  }
  return { view: await nativeReply(read, owner) };
}
