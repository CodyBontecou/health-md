import type { JsonValue } from '../../encoding/types.js';
import { decodeUtf8 } from '../../encoding/utf8.js';
import { canonical, dataFields } from './native-query.js';

const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (value: number): JsonValue => ({ kind: 'number', lexeme: String(value) });
const object = (value: Record<string, JsonValue>): JsonValue => ({
  kind: 'object', entries: Object.entries(value).map(([key, value]) => ({ key, value })),
});

/** Present the native host's explicit unpaired, wake-disabled observation. */
export async function readBoundUnpairedDoctorResult(native: unknown): Promise<JsonValue> {
  const port = dataFields(native, ['readUnpairedDoctor']);
  if (!Object.isFrozen(native) || typeof port.readUnpairedDoctor !== 'function') throw new Error('Unpaired doctor proof unavailable.');
  const pending: unknown = Reflect.apply(port.readUnpairedDoctor, native, []);
  if (!(pending instanceof Promise) || Object.getPrototypeOf(pending) !== Promise.prototype ||
      Object.hasOwn(pending, 'then') || Object.hasOwn(pending, 'constructor')) throw new Error('Unpaired doctor proof unavailable.');
  const proof: unknown = await pending;
  const status = dataFields(proof, ['source', 'wake']);
  if (!Object.isFrozen(proof) || status.source !== 'unpaired' || status.wake !== 'disabled_wait_only') {
    throw new Error('Unpaired doctor proof unavailable.');
  }
  const body = decodeUtf8(await canonical(object({
    schema: text('healthmd.direct_readiness'), schema_version: number(1),
    status: text('not_paired'), ready: { kind: 'boolean', value: false }, next_tool: { kind: 'null' },
    message: text('Run `healthmd direct pair` locally, then scan its QR from Sync > Direct CLI Access > Scan Pairing QR in foreground Health.md.'),
    wake: object({
      enabled: { kind: 'boolean', value: false }, timeout_seconds: number(0),
      enrollment: object({ state: text('unavailable'), mode: text('wait_only') }),
    }),
  })));
  if (body === undefined) throw new Error('Unpaired doctor proof unavailable.');
  return object({
    content: { kind: 'array', items: [object({ type: text('text'), text: text(body) })] },
    isError: { kind: 'boolean', value: false },
  });
}
