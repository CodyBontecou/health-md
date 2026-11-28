import type { JsonValue } from '../../encoding/types.js';
import { decodeUtf8 } from '../../encoding/utf8.js';
import { canonical, dataFields } from './native-query.js';

const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (value: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(value).map(([key, value]) => ({ key, value })),
});

async function observation(native: unknown, method: 'readUnpairedDoctor' | 'readUnpairedStatus'): Promise<unknown> {
  const read = dataFields(native, [method])[method];
  if (!Object.isFrozen(native) || typeof read !== 'function') throw new Error('Unpaired source proof unavailable.');
  const pending: unknown = Reflect.apply(read, native, []);
  if (!(pending instanceof Promise) || Object.getPrototypeOf(pending) !== Promise.prototype ||
      Object.hasOwn(pending, 'then') || Object.hasOwn(pending, 'constructor')) throw new Error('Unpaired source proof unavailable.');
  return await pending;
}

async function toolResult(fields: Record<string, JsonValue>, isError: boolean): Promise<JsonValue> {
  const body = decodeUtf8(await canonical(object(fields)));
  if (body === undefined) throw new Error('Unpaired source result unavailable.');
  return object({
    content: { kind: 'array', items: [object({ type: text('text'), text: text(body) })] },
    isError: { kind: 'boolean', value: isError },
  });
}

/** Present the native host's explicit unpaired, wake-disabled observation. */
export async function readBoundUnpairedDoctorResult(native: unknown): Promise<JsonValue> {
  const proof = await observation(native, 'readUnpairedDoctor');
  const status = dataFields(proof, ['source', 'wake']);
  if (!Object.isFrozen(proof) || status.source !== 'unpaired' || status.wake !== 'disabled_wait_only') {
    throw new Error('Unpaired doctor proof unavailable.');
  }
  return toolResult({
    schema: text('healthmd.direct_readiness'), schema_version: number(1),
    status: text('not_paired'), ready: { kind: 'boolean', value: false }, next_tool: { kind: 'null' },
    message: text('Run `healthmd direct pair` locally, then scan its QR from Sync > Direct CLI Access > Scan Pairing QR in foreground Health.md.'),
    wake: object({
      enabled: { kind: 'boolean', value: false }, timeout_seconds: number(0),
      enrollment: object({ state: text('unavailable'), mode: text('wait_only') }),
    }),
  }, false);
}

/** Present the native status refusal for an unpaired source with no device selected. */
export async function readBoundUnpairedStatusResult(native: unknown): Promise<JsonValue> {
  const proof = await observation(native, 'readUnpairedStatus');
  const status = dataFields(proof, ['source', 'deviceSelection']);
  if (!Object.isFrozen(proof) || status.source !== 'unpaired' || status.deviceSelection !== 'unspecified') {
    throw new Error('Unpaired status proof unavailable.');
  }
  return toolResult({
    error: text('healthmd_not_paired'),
    message: text('No mobile source is paired. Pair a supported device first.'),
  }, true);
}
