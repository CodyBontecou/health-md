import { losslessJson } from '../encoding/json.js';
import type { CompleteReplayManifest } from './agent-data-ingest-replay.js';

const maximumPayloadBytes = 65_536;

export interface FreshAppleV8MalformedIndex {
  readonly artifact: Readonly<{
    artifact_id: string;
    relative_path: string;
    byte_count_decimal: string;
    media_type: 'application/json';
    physical_format: 'json';
    capture_status: 'complete';
    schemas: readonly [Readonly<{ schema: 'healthmd.health_data'; schema_version_decimal: '8' }>];
    detail_levels: readonly [];
    record_count_decimal: '0';
  }>;
  readonly records: readonly [];
}

export class FreshAppleV8MalformedScope extends Error {
  constructor() {
    super('Private malformed Apple-v8 ingest scope');
  }
}

/** Complete Apple-v8 declaration already admitted by the native upload/manifest owner. */
export async function deriveFreshAppleV8MalformedIndex(
  bytes: Uint8Array,
  verified: CompleteReplayManifest,
  hash: (bytes: Uint8Array) => Promise<string>,
  yieldToHost: () => Promise<void>,
): Promise<FreshAppleV8MalformedIndex> {
  const { byteCountDecimal, sha256 } = verified;
  const length = bytes.byteLength;
  if (length === 0 || length > maximumPayloadBytes || String(length) !== byteCountDecimal ||
      !/^[0-9a-f]{64}$/.test(sha256) ||
      (typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer)) {
    throw new FreshAppleV8MalformedScope();
  }
  const owned = new Uint8Array(bytes);
  const actualDigest = await hash(new Uint8Array(owned));
  if (actualDigest !== sha256) throw new FreshAppleV8MalformedScope();

  const parse = await losslessJson.parse(owned, { maximumBytes: maximumPayloadBytes, yieldToHost });
  if (parse.ok || parse.reason !== 'malformed') throw new FreshAppleV8MalformedScope();
  return Object.freeze({
    artifact: Object.freeze({
      artifact_id: sha256,
      relative_path: `ingest/${sha256}`,
      byte_count_decimal: byteCountDecimal,
      media_type: 'application/json',
      physical_format: 'json',
      capture_status: 'complete',
      schemas: Object.freeze([Object.freeze({ schema: 'healthmd.health_data', schema_version_decimal: '8' })] as const),
      detail_levels: Object.freeze([] as const),
      record_count_decimal: '0',
    }),
    records: Object.freeze([] as const),
  });
}
