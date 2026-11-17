import type {
  DirectDevicesDocument,
  NativePairedSourcesFailure,
  NativePairedSourcesPort,
  NativeUnorderedPairedSourcesPort,
} from './direct-devices.types.js';
import { stableRust188NameOrder } from '../domain/device-name-order.js';

const messages: Readonly<Record<NativePairedSourcesFailure, string>> = {
  direct_trust_invalid: 'Direct trust state is invalid.',
  direct_storage_unavailable: 'Native credential storage is unavailable.',
  direct_storage_outcome_unknown: 'A native credential mutation may have completed. Inspect pairing state before retrying.',
};

export class DirectDevicesFailure extends Error {
  constructor(readonly code: NativePairedSourcesFailure) {
    super(messages[code]);
    this.name = 'DirectDevicesFailure';
  }
}

const unavailable = (): never => { throw new DirectDevicesFailure('direct_storage_unavailable'); };

/** Snapshot only closed data fields; never read an accessor or retain native objects. */
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) return unavailable();
  const snapshot: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return unavailable();
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function nativeString(value: unknown): string {
  return typeof value === 'string' ? value : unavailable();
}

function uuid(value: unknown): string {
  const text = nativeString(value);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(text) ||
      text === '00000000-0000-0000-0000-000000000000') return unavailable();
  return text;
}

function nonemptyScalarString(value: unknown): string {
  const text = nativeString(value);
  if (text.length === 0) return unavailable();
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = text.charCodeAt(++index);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return unavailable();
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return unavailable();
  }
  return text;
}

function project(reply: unknown): DirectDevicesDocument | NativePairedSourcesFailure {
  if (reply === null || typeof reply !== 'object') return unavailable();
  // Inspect the discriminator without invoking user-supplied getters.
  const status = Object.getOwnPropertyDescriptor(reply, 'status');
  if (!status || !Object.hasOwn(status, 'value')) return unavailable();
  if (status.value === 'failure') {
    const failure = record(reply, ['status', 'reason']);
    if (failure.status !== 'failure') return unavailable();
    const reason = failure.reason;
    if (reason !== 'direct_trust_invalid' && reason !== 'direct_storage_unavailable' && reason !== 'direct_storage_outcome_unknown') return unavailable();
    return reason;
  }
  if (status.value !== 'success') return unavailable();
  const success = record(reply, ['status', 'installationId', 'sources']);
  if (success.status !== 'success') return unavailable();
  const installationId = uuid(success.installationId);
  if (!Array.isArray(success.sources)) return unavailable();
  const sources: unknown[] = success.sources;
  // Dense, closed arrays avoid inherited elements and hidden diagnostic fields.
  const length = Object.getOwnPropertyDescriptor(sources, 'length');
  if (!length || !Object.hasOwn(length, 'value') || !Number.isInteger(length.value) || length.value < 0) return unavailable();
  const count: number = length.value;
  const own = Reflect.ownKeys(sources);
  if (own.length !== count + 1 || own.some(key => key !== 'length' &&
      (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= count))) return unavailable();
  const devices: DirectDevicesDocument['devices'][number][] = [];
  for (let index = 0; index < count; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(sources, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) return unavailable();
    const source = record(descriptor.value, ['installationId', 'displayName', 'pairedAtUtcSeconds', 'lastConnectedAtUtcSeconds', 'platform']);
    const platform = source.platform;
    if (platform !== null && platform !== 'ios' && platform !== 'android') return unavailable();
    devices.push({
      installation_id: uuid(source.installationId),
      name: nonemptyScalarString(source.displayName),
      paired_at: nonemptyScalarString(source.pairedAtUtcSeconds),
      last_connected_at: nonemptyScalarString(source.lastConnectedAtUtcSeconds),
      platform,
    });
  }
  return { schema: 'healthmd.direct_devices', schema_version: 1, installation_id: installationId, devices };
}

async function loadProjected(load: () => Promise<unknown>): Promise<DirectDevicesDocument> {
  let reply: unknown;
  try {
    reply = await load();
  } catch {
    // Native failures are closed reply values; arbitrary callback exceptions carry no authority.
    return unavailable();
  }
  let result: DirectDevicesDocument | NativePairedSourcesFailure;
  try {
    result = project(reply);
  } catch {
    return unavailable();
  }
  if (typeof result === 'string') throw new DirectDevicesFailure(result);
  return result;
}

/** One native context owns identity, trust binding, ordering and date formatting. */
export async function listDirectDevices(port: NativePairedSourcesPort): Promise<DirectDevicesDocument> {
  return loadProjected(() => port.loadOwnerBoundSources());
}

/** Native validation/date authority with portable, pinned Rust display-name ordering. */
export async function listUnorderedDirectDevices(port: NativeUnorderedPairedSourcesPort): Promise<DirectDevicesDocument> {
  const document = await loadProjected(() => port.loadOwnerBoundUnorderedSources());
  try {
    return { ...document, devices: stableRust188NameOrder(document.devices) };
  } catch {
    return unavailable();
  }
}
