import { writeAndroidRawSnapshotV1Json } from '../encoding/android-raw-snapshot-json.js';
import { losslessJson } from '../encoding/json.js';
import type { ByteSink, JsonParseOptions, JsonValue } from '../encoding/types.js';

type JsonObject = Extract<JsonValue, { kind: 'object' }>;
type ItemStream = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

export interface AndroidRawSnapshotV1LogicalSource {
  readonly header: Uint8Array;
  readonly records: ItemStream;
  readonly issues: ItemStream;
}

async function readObject(bytes: Uint8Array, options: JsonParseOptions): Promise<JsonObject> {
  if (!Number.isSafeInteger(options.maximumBytes) || options.maximumBytes <= 0) {
    throw Error('android_raw_snapshot_v1_invalid_limit');
  }
  const parsed = await losslessJson.parse(bytes, options);
  if (!parsed.ok) throw Error(`android_raw_snapshot_v1_${parsed.reason}`);
  if (parsed.value.kind !== 'object') throw Error('android_raw_snapshot_v1_invalid_object');
  return parsed.value;
}

function getField(value: JsonObject, key: string): JsonValue | undefined {
  for (let index = value.entries.length - 1; index >= 0; index--) {
    const entry = value.entries[index]!;
    if (entry.key === key) return entry.value;
  }
  return undefined;
}

function logicalHeader(header: JsonObject): JsonObject {
  const request = getField(header, 'request');
  if (request?.kind !== 'object') throw Error('android_raw_snapshot_v1_invalid_request');
  const format = getField(request, 'format');
  if (format?.kind !== 'string' || (format.value !== 'JSON' && format.value !== 'NDJSON')) {
    throw Error('android_raw_snapshot_v1_invalid_format');
  }
  const normalized: JsonObject = {
    ...request,
    entries: [...request.entries, { key: 'format', value: { kind: 'string', value: 'JSON' } }],
  };
  return { ...header, entries: [...header.entries, { key: 'request', value: normalized }] };
}

async function writeLogicalItem(kind: 'header' | 'record' | 'issue', value: JsonObject,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  await sink.write(Uint8Array.from(kind + '\0', character => character.charCodeAt(0)));
  await writeAndroidRawSnapshotV1Json(value, sink, options.yieldToHost);
  await sink.write(Uint8Array.of(10));
}

/**
 * Writes the logical SHA-256 input from the native stream of already ordered survivors and issues.
 * The host owns SHA-256 and must discard the digest on failure, including cancellation.
 * Each item is independently bounded by options.maximumBytes.
 */
export async function writeAndroidRawSnapshotV1LogicalPreimage(source: AndroidRawSnapshotV1LogicalSource,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  await writeLogicalItem('header', logicalHeader(await readObject(source.header, options)), sink, options);
  for await (const bytes of source.records) {
    await writeLogicalItem('record', await readObject(bytes, options), sink, options);
  }
  for await (const bytes of source.issues) {
    await writeLogicalItem('issue', await readObject(bytes, options), sink, options);
  }
}

/** Writes the checksum input for a finalized Health Connect identity. */
export async function writeAndroidRawSnapshotV1RecordPreimage(record: Uint8Array,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  const value = await readObject(record, options);
  const kind = getField(value, 'recordKind');
  if (kind?.kind !== 'string' || kind.value !== 'health_connect_record') {
    throw Error('android_raw_snapshot_v1_invalid_record_kind');
  }
  const entries = value.entries.filter(entry => entry.key !== 'hash');
  await writeAndroidRawSnapshotV1Json({ ...value, entries }, sink, options.yieldToHost);
}

/** Writes the canonical manifest with both checksum members omitted. */
export async function writeAndroidRawSnapshotV1ManifestPreimage(manifest: Uint8Array,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  const value = await readObject(manifest, options);
  const entries = value.entries.filter(entry => entry.key !== 'manifestChecksumSha256' && entry.key !== 'artifactChecksumSha256');
  await writeAndroidRawSnapshotV1Json({ ...value, entries }, sink, options.yieldToHost);
}
