import { writeAndroidRawSnapshotV1Json } from '../encoding/android-raw-snapshot-json.js';
import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { isChronoCalendarSecond } from '../encoding/chrono-calendar-range.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import { serdeJsonEqual } from '../encoding/serde-json-equality.js';
import { SerdeRawJson } from '../encoding/serde-raw-json.js';
import type { ByteSink, JsonParseOptions, JsonValue } from '../encoding/types.js';
import { compareStrings } from '../encoding/utf8.js';
import { healthConnectRawSelection } from '../generated/android-raw-selection.js';
import type { ShadowSha256Port } from './android-frozen-daily-shadow.types.js';

type JsonObject = Extract<JsonValue, { kind: 'object' }>;
type ItemStream = Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/** Retained authority supplies this context independently of the artifact bytes. */
export interface AndroidRawSnapshotV1Binding {
  readonly providerId: string;
  readonly scope: 'ALL_AUTHORIZED_SUPPORTED_DATA' | 'SELECTED_RECORD_TYPES';
  readonly selectedMetricIds: readonly string[];
  readonly includeExerciseRoutes: boolean;
  readonly timeZoneId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly snapshotStatus: 'COMPLETE' | 'PARTIAL';
  readonly logicalSha256: string;
  calendarDateAtSecond(second: bigint, timeZoneId: string): string | undefined;
}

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
  sink: ByteSink, options: JsonParseOptions, nativeReceiver = false): Promise<void> {
  await sink.write(Uint8Array.from(kind + '\0', character => character.charCodeAt(0)));
  const write = nativeReceiver && kind === 'header' ? losslessJson.writeCanonical : writeAndroidRawSnapshotV1Json;
  await write(value, sink, options.yieldToHost);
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

async function writeProviderPreimage(value: JsonObject, sink: ByteSink, options: JsonParseOptions): Promise<void> {
  const payload = getField(value, 'providerPayload');
  if (payload?.kind !== 'object') throw Error('android_raw_snapshot_v1_invalid_provider_payload');
  const encoded = getField(payload, 'responseBytesBase64');
  const claim = getField(payload, 'responseSha256');
  const recordHash = getField(value, 'hash');
  if (claim?.kind !== 'string' || claim.value.length !== 64 || !/^[0-9a-f]{64}$/u.test(claim.value) ||
      recordHash?.kind !== 'string' || recordHash.value !== claim.value) {
    throw Error('android_raw_snapshot_v1_provider_checksum_claim');
  }
  if (encoded?.kind !== 'string' || encoded.value.length % 4 !== 0) {
    throw Error('android_raw_snapshot_v1_invalid_provider_bytes');
  }
  // Native producers emit padded standard Base64. Keep the hash sink bounded
  // and apply the receiver's canonical unused-bit rule to the final quartet.
  const chunkSize = 32_768;
  for (let at = 0; at < encoded.value.length; at += chunkSize) {
    const chunk = encoded.value.slice(at, at + chunkSize);
    const digits = at + chunk.length === encoded.value.length ? chunk.replace(/={1,2}$/u, '') : chunk;
    if (/[^A-Za-z0-9+/]/u.test(digits)) throw Error('android_raw_snapshot_v1_invalid_provider_bytes');
    const bytes = decodeBase64UrlNoPad(digits.replaceAll('+', '-').replaceAll('/', '_'));
    if (!bytes) throw Error('android_raw_snapshot_v1_invalid_provider_bytes');
    await options.yieldToHost();
    await sink.write(bytes);
  }
}

/** Writes the checksum input for a finalized Health Connect record or exact provider response. */
export async function writeAndroidRawSnapshotV1RecordPreimage(record: Uint8Array,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  return writeRecordPreimage(await readObject(record, options), sink, options);
}

async function writeRecordPreimage(value: JsonObject, sink: ByteSink, options: JsonParseOptions): Promise<void> {
  const kind = getField(value, 'recordKind');
  if (kind?.kind === 'string' && kind.value === 'provider_payload') {
    return writeProviderPreimage(value, sink, options);
  }
  if (kind?.kind !== 'string' || kind.value !== 'health_connect_record') {
    throw Error('android_raw_snapshot_v1_invalid_record_kind');
  }
  const entries = value.entries.filter(entry => entry.key !== 'hash');
  await writeAndroidRawSnapshotV1Json({ ...value, entries }, sink, options.yieldToHost);
}

/** Writes the canonical manifest with both checksum members omitted. */
export async function writeAndroidRawSnapshotV1ManifestPreimage(manifest: Uint8Array,
  sink: ByteSink, options: JsonParseOptions): Promise<void> {
  return writeManifestPreimage(await readObject(manifest, options), sink, options);
}

async function writeManifestPreimage(value: JsonObject, sink: ByteSink, options: JsonParseOptions,
  nativeReceiver = false): Promise<void> {
  const entries = value.entries.filter(entry => entry.key !== 'manifestChecksumSha256' && entry.key !== 'artifactChecksumSha256');
  const write = nativeReceiver ? losslessJson.writeCanonical : writeAndroidRawSnapshotV1Json;
  await write({ ...value, entries }, sink, options.yieldToHost);
}

function stringField(value: JsonObject, key: string): string | undefined {
  const field = getField(value, key);
  return field?.kind === 'string' ? field.value : undefined;
}

function hasFields(value: JsonObject, keys: readonly string[]): boolean {
  return keys.every(key => getField(value, key) !== undefined);
}

function validRecordMetadata(record: JsonObject): boolean {
  return hasFields(record, ['startTime', 'endTime', 'startZoneOffsetSeconds', 'endZoneOffsetSeconds',
    'metadata', 'providerPayload']) && stringField(record, 'nativeIdentity') !== undefined &&
    getField(record, 'source')?.kind === 'object' && getField(record, 'fields')?.kind === 'object';
}

function validIssueMetadata(issue: JsonObject): boolean {
  const severity = stringField(issue, 'severity');
  return stringField(issue, 'code') !== undefined && stringField(issue, 'message') !== undefined &&
    (severity === 'INFO' || severity === 'WARNING' || severity === 'ERROR') &&
    getField(issue, 'retryable')?.kind === 'boolean' && getField(issue, 'recordType') !== undefined;
}

function countField(value: JsonObject, key: string): bigint | undefined {
  const field = getField(value, key);
  return field?.kind === 'number' ? exactScalars.parseU64(field.lexeme) : undefined;
}

async function digest<T>(port: ShadowSha256Port, operation: (sink: ByteSink) => Promise<T>): Promise<[T, string]> {
  const handle = await port.create();
  let finished = false;
  try {
    const result = await operation({ write: bytes => port.update(handle, bytes) });
    const sha256 = await port.finish(handle);
    finished = true;
    if (!isDigest(sha256)) throw Error('android_raw_snapshot_v1_invalid_hash_port');
    return [result, sha256];
  } finally {
    if (!finished) await port.discard(handle);
  }
}

function isDigest(value: string): boolean {
  return value.length === 64 && /^[0-9a-f]+$/u.test(value);
}

async function readNdjsonLines(chunks: ItemStream, limit: number, artifact: ByteSink,
  accept: (line: Uint8Array) => Promise<void>): Promise<void> {
  let buffer = new Uint8Array(Math.min(4096, limit));
  let used = 0;
  for await (const chunk of chunks) {
    if (chunk.byteLength > 65_536) throw Error('android_raw_snapshot_v1_invalid_chunk');
    if (chunk.byteLength === 0) continue;
    await artifact.write(chunk);
    let at = 0;
    while (at < chunk.length) {
      const newline = chunk.indexOf(10, at);
      const end = newline < 0 ? chunk.length : newline;
      const size = used + end - at;
      // The receiver's line limit includes the line feed.
      if (size >= limit) throw Error('android_raw_snapshot_v1_too_large');
      if (size > buffer.length) {
        const grown = new Uint8Array(Math.min(limit, Math.max(size, buffer.length * 2)));
        grown.set(buffer.subarray(0, used));
        buffer = grown;
      }
      buffer.set(chunk.subarray(at, end), used);
      used = size;
      if (newline < 0) break;
      await accept(buffer.subarray(0, used));
      used = 0;
      at = newline + 1;
    }
  }
  if (used !== 0) throw Error('android_raw_snapshot_v1_ndjson_framing');
}

type SnapshotFormat = 'JSON' | 'NDJSON';
type FrameKind = 'header' | 'record' | 'issue' | 'manifest';
type ReadFrames = (artifact: ByteSink, accept: (kind: FrameKind, value: JsonObject) => Promise<void>) => Promise<void>;

async function readBoundJsonDocument(bytes: Uint8Array, options: JsonParseOptions,
  accept: Parameters<ReadFrames>[1]): Promise<void> {
  const root = await new SerdeRawJson(bytes, options).object();
  const header = root.get('header');
  const records = root.get('records');
  const issues = root.get('issues');
  const manifest = root.get('manifest');
  if (root.size !== 4 || !header || !records || !issues || !manifest) {
    throw Error('android_raw_snapshot_v1_json_framing');
  }
  await accept('header', await readObject(header, options));
  await new SerdeRawJson(records, options).array(async record => accept('record', await readObject(record, options)));
  await new SerdeRawJson(issues, options).array(async issue => accept('issue', await readObject(issue, options)));
  await accept('manifest', await readObject(manifest, options));
}

async function readJsonDocument(chunks: ItemStream, artifact: ByteSink, options: JsonParseOptions,
  accept: Parameters<ReadFrames>[1], nativeReceiver: boolean): Promise<void> {
  let buffer = new Uint8Array(Math.min(4096, options.maximumBytes));
  let used = 0;
  for await (const chunk of chunks) {
    if (chunk.byteLength > 65_536) throw Error('android_raw_snapshot_v1_invalid_chunk');
    if (chunk.byteLength === 0) continue;
    const size = used + chunk.byteLength;
    if (size > options.maximumBytes) throw Error('android_raw_snapshot_v1_too_large');
    await artifact.write(chunk);
    if (size > buffer.length) {
      const grown = new Uint8Array(Math.min(options.maximumBytes, Math.max(size, buffer.length * 2)));
      grown.set(buffer.subarray(0, used));
      buffer = grown;
    }
    buffer.set(chunk, used);
    used = size;
  }
  const bytes = buffer.subarray(0, used);
  if (nativeReceiver) return readBoundJsonDocument(bytes, options, accept);
  const root = await readObject(bytes, options);
  const header = getField(root, 'header');
  const records = getField(root, 'records');
  const issues = getField(root, 'issues');
  const manifest = getField(root, 'manifest');
  if (root.entries.length !== 4 || header?.kind !== 'object' || records?.kind !== 'array' ||
      issues?.kind !== 'array' || manifest?.kind !== 'object') {
    throw Error('android_raw_snapshot_v1_json_framing');
  }
  await accept('header', header);
  for (const record of records.items) {
    if (record.kind !== 'object') throw Error('android_raw_snapshot_v1_json_framing');
    await accept('record', record);
  }
  for (const issue of issues.items) {
    if (issue.kind !== 'object') throw Error('android_raw_snapshot_v1_json_framing');
    await accept('issue', issue);
  }
  await accept('manifest', manifest);
}

async function readBoundNdjsonLine(line: Uint8Array, options: JsonParseOptions,
  accept: Parameters<ReadFrames>[1]): Promise<void> {
  const envelope = await new SerdeRawJson(line, options).object();
  const type = envelope.get('kind');
  if (envelope.size !== 2 || type === undefined) throw Error('android_raw_snapshot_v1_ndjson_framing');
  const parsed = await losslessJson.parse(type, options);
  const kind = parsed.ok && parsed.value.kind === 'string' ? parsed.value.value : undefined;
  if (kind !== 'header' && kind !== 'record' && kind !== 'issue' && kind !== 'manifest') {
    throw Error('android_raw_snapshot_v1_ndjson_framing');
  }
  const payload = envelope.get(kind);
  if (!payload) throw Error('android_raw_snapshot_v1_ndjson_framing');
  await accept(kind, await readObject(payload, options));
}

async function readNdjsonDocument(chunks: ItemStream, artifact: ByteSink, options: JsonParseOptions,
  accept: Parameters<ReadFrames>[1], nativeReceiver: boolean): Promise<void> {
  await readNdjsonLines(chunks, options.maximumBytes, artifact, async line => {
    if (line.length === 0) throw Error('android_raw_snapshot_v1_ndjson_framing');
    if (nativeReceiver) return readBoundNdjsonLine(line, options, accept);
    const envelope = await readObject(line, options);
    const kind = stringField(envelope, 'kind');
    if (kind !== 'header' && kind !== 'record' && kind !== 'issue' && kind !== 'manifest') {
      throw Error('android_raw_snapshot_v1_ndjson_framing');
    }
    const value = getField(envelope, kind);
    if (envelope.entries.length !== 2 || value?.kind !== 'object') {
      throw Error('android_raw_snapshot_v1_ndjson_framing');
    }
    await accept(kind, value);
  });
}

function checkWireCounts(manifest: JsonObject, observed: Map<string, bigint>): void {
  const counts = getField(manifest, 'typeCounts');
  if (counts?.kind !== 'array' || counts.items.length !== observed.size) throw Error('android_raw_snapshot_v1_type_counts');
  let prior: string | undefined;
  for (const row of counts.items) {
    if (row.kind !== 'object' || row.entries.some(entry => entry.key !== 'wireType' && entry.key !== 'count')) {
      throw Error('android_raw_snapshot_v1_type_counts');
    }
    const wire = stringField(row, 'wireType');
    if (wire === undefined || (prior !== undefined && compareStrings(prior, wire) >= 0) ||
        !observed.has(wire) || countField(row, 'count') !== observed.get(wire)) {
      throw Error('android_raw_snapshot_v1_type_counts');
    }
    prior = wire;
  }
}

const reportStatuses = new Set(['exported', 'not_selected', 'permission_not_granted',
  'feature_unavailable', 'history_permission_missing', 'read_error', 'unsupported_by_provider']);
const reportRanges = new Set(['instant', 'overlap', 'unbounded_non_temporal']);

function checkTypeReports(manifest: JsonObject, observed: ReadonlyMap<string, bigint>,
  selectedWireTypes: ReadonlySet<string> | undefined): void {
  const reports = getField(manifest, 'typeReports');
  if (reports?.kind !== 'array') throw Error('android_raw_snapshot_v1_type_reports');

  const remaining = new Map(observed);
  let prior: string | undefined;
  for (const row of reports.items) {
    if (row.kind !== 'object') throw Error('android_raw_snapshot_v1_type_reports');
    const key = stringField(row, 'typeKey');
    const wire = stringField(row, 'wireType');
    const status = stringField(row, 'status');
    const range = stringField(row, 'rangeBehavior');
    const records = countField(row, 'recordCount');
    const issues = countField(row, 'issueCount');
    if (key === undefined || (prior !== undefined && compareStrings(prior, key) >= 0) ||
        wire === undefined || status === undefined || !reportStatuses.has(status) ||
        range === undefined || !reportRanges.has(range) || records === undefined || issues === undefined ||
        (status !== 'exported' && records !== 0n) || (status === 'not_selected' && issues !== 0n) ||
        !['permission', 'feature', 'message'].every(field => {
          const kind = getField(row, field)?.kind;
          return kind === 'string' || kind === 'null';
        })) {
      throw Error('android_raw_snapshot_v1_type_reports');
    }
    if (selectedWireTypes && selectedWireTypes.has(wire) === (status === 'not_selected')) {
      throw Error('android_raw_snapshot_v1_report_selection');
    }
    prior = key;
    if (records === 0n) continue;
    // A wire type can be split across several report keys. Subtracting from
    // the observed count bounds the total and keeps zero-record reports valid.
    const count = remaining.get(wire) ?? 0n;
    if (records > count) throw Error('android_raw_snapshot_v1_type_reports');
    if (records === count) remaining.delete(wire);
    else remaining.set(wire, count - records);
  }
  if (remaining.size !== 0) throw Error('android_raw_snapshot_v1_type_reports');
}

function selectedHealthConnectWireTypes(binding: AndroidRawSnapshotV1Binding | undefined): ReadonlySet<string> | undefined {
  if (binding?.providerId !== 'health_connect' || binding.scope !== 'SELECTED_RECORD_TYPES') return undefined;
  const metrics = new Set(binding.selectedMetricIds);
  return new Set(healthConnectRawSelection.filter(([, ids]) => ids.some(id => metrics.has(id))).map(([wire]) => wire));
}

function snapshotSecond(value: JsonValue | undefined, exclusiveEnd: boolean): bigint | undefined {
  if (value?.kind !== 'object') return undefined;
  const epoch = getField(value, 'epochSecond');
  const nanos = countField(value, 'nano');
  if (nanos === undefined || nanos >= 2_000_000_000n) return undefined;
  let second: bigint | undefined;
  if (epoch?.kind === 'number') second = exactScalars.parseI64(epoch.lexeme);
  if (epoch?.kind === 'string' && /^[+-]?[0-9]+$/u.test(epoch.value)) {
    const magnitude = epoch.value.replace(/^[+-]?0*/u, '') || '0';
    const negative = epoch.value.startsWith('-') && magnitude !== '0';
    second = exactScalars.parseI64(negative ? '-' + magnitude : magnitude);
  }
  if (second === undefined || !isChronoCalendarSecond(second) ||
      (nanos >= 1_000_000_000n && (second % 60n + 60n) % 60n !== 59n)) return undefined;
  // Subtract one nanosecond from the exclusive endpoint before projecting it.
  return exclusiveEnd && nanos === 0n ? second - 1n : second;
}

function checkBoundHeader(header: JsonObject, request: JsonObject, binding: AndroidRawSnapshotV1Binding): void {
  const capabilities = getField(header, 'capabilities');
  const metrics = getField(request, 'selectedMetricIds');
  const routes = getField(request, 'includeExerciseRoutes');
  const start = snapshotSecond(getField(request, 'startTime'), false);
  const end = snapshotSecond(getField(request, 'endTime'), true);
  if (capabilities?.kind !== 'object' || stringField(capabilities, 'providerId') !== binding.providerId ||
      stringField(request, 'scope') !== binding.scope || stringField(request, 'calendarZoneId') !== binding.timeZoneId ||
      metrics?.kind !== 'array' || metrics.items.length !== binding.selectedMetricIds.length ||
      metrics.items.some((item, index) => item.kind !== 'string' || item.value !== binding.selectedMetricIds[index]) ||
      routes?.kind !== 'boolean' || routes.value !== binding.includeExerciseRoutes ||
      start === undefined || end === undefined ||
      binding.calendarDateAtSecond(start, binding.timeZoneId) !== binding.startDate ||
      binding.calendarDateAtSecond(end, binding.timeZoneId) !== binding.endDate) {
    throw Error('android_raw_snapshot_v1_request_binding');
  }
}

/**
 * Verify bounded NDJSON framing and checksums before handing an artifact to a receiver.
 * A receiver binding requires the physical digest from the transfer manifest and applies
 * the incumbent receiver's envelope and checksum rules. The native host retains transfer authority.
 */
export async function verifyAndroidRawSnapshotV1Ndjson(chunks: ItemStream, sha256: ShadowSha256Port,
  options: JsonParseOptions, expectedArtifactSha256?: string,
  binding?: AndroidRawSnapshotV1Binding): Promise<{ readonly artifactSha256: string; readonly logicalSha256: string }> {
  return verifySnapshot('NDJSON', (artifact, accept) => readNdjsonDocument(chunks, artifact, options, accept, binding !== undefined),
    sha256, options, expectedArtifactSha256, binding);
}

/** Verify the bounded whole-document JSON form of the raw snapshot v1 checksum contract. */
export async function verifyAndroidRawSnapshotV1Json(chunks: ItemStream, sha256: ShadowSha256Port,
  options: JsonParseOptions, expectedArtifactSha256?: string,
  binding?: AndroidRawSnapshotV1Binding): Promise<{ readonly artifactSha256: string; readonly logicalSha256: string }> {
  return verifySnapshot('JSON', (artifact, accept) => readJsonDocument(chunks, artifact, options, accept, binding !== undefined),
    sha256, options, expectedArtifactSha256, binding);
}

async function verifySnapshot(format: SnapshotFormat, readFrames: ReadFrames, sha256: ShadowSha256Port,
  options: JsonParseOptions, expectedArtifactSha256: string | undefined, binding: AndroidRawSnapshotV1Binding | undefined) {
  if (!Number.isSafeInteger(options.maximumBytes) || options.maximumBytes < 2 || options.maximumBytes > 67_108_864) {
    throw Error('android_raw_snapshot_v1_invalid_limit');
  }
  const nativeReceiver = binding !== undefined;
  if ((nativeReceiver && expectedArtifactSha256 === undefined) ||
      (expectedArtifactSha256 !== undefined && !isDigest(expectedArtifactSha256))) {
    throw Error('android_raw_snapshot_v1_artifact_checksum');
  }
  const [{ logicalSha256, embedded }, artifactSha256] = await digest(sha256, async artifact => {
    let snapshotId: JsonValue | undefined;
    let final: JsonObject | undefined;
    let recordCount = 0n;
    let issueCount = 0n;
    const observed = new Map<string, bigint>();
    const [, logicalSha256] = await digest(sha256, async logical => {
      await readFrames(artifact, async (kind, value) => {
        if (final !== undefined) throw Error('android_raw_snapshot_v1_ndjson_framing');
        if (kind === 'header' && snapshotId === undefined) {
          const request = getField(value, 'request');
          snapshotId = getField(value, 'snapshotId');
          if (snapshotId === undefined || (!nativeReceiver && (snapshotId.kind !== 'string' || !snapshotId.value)) ||
              stringField(value, 'schema') !== 'healthmd.raw-snapshot' || countField(value, 'version') !== 1n ||
              request?.kind !== 'object' || stringField(request, 'format') !== format) {
            throw Error('android_raw_snapshot_v1_header');
          }
          if (binding) checkBoundHeader(value, request, binding);
          await writeLogicalItem('header', logicalHeader(value), logical, options, nativeReceiver);
        } else if (snapshotId === undefined) {
          throw Error('android_raw_snapshot_v1_ndjson_framing');
        } else if (kind === 'record' && (nativeReceiver || issueCount === 0n)) {
          const wire = stringField(value, 'wireType');
          if (wire === undefined || (!nativeReceiver && (wire.length === 0 || wire.length > 256)) ||
              !validRecordMetadata(value)) {
            throw Error('android_raw_snapshot_v1_record');
          }
          const fields = getField(value, 'fields');
          if (binding?.includeExerciseRoutes === false && wire === 'exercise_session' &&
              fields?.kind === 'object' && getField(fields, 'route') !== undefined) {
            throw Error('android_raw_snapshot_v1_route_policy');
          }
          const [, computed] = await digest(sha256, sink => writeRecordPreimage(value, sink, options));
          if (computed !== stringField(value, 'hash')) throw Error('android_raw_snapshot_v1_record_checksum');
          if (!nativeReceiver && !observed.has(wire) && observed.size === 4096) {
            throw Error('android_raw_snapshot_v1_type_counts');
          }
          observed.set(wire, (observed.get(wire) ?? 0n) + 1n);
          recordCount++;
          await writeLogicalItem('record', value, logical, options);
        } else if (kind === 'issue') {
          if (!validIssueMetadata(value)) throw Error('android_raw_snapshot_v1_issue');
          issueCount++;
          await writeLogicalItem('issue', value, logical, options);
        } else if (kind === 'manifest') {
          final = value;
        } else {
          throw Error('android_raw_snapshot_v1_ndjson_framing');
        }
      });
      if (final === undefined) throw Error('android_raw_snapshot_v1_manifest_missing');
    });
    if (final === undefined || stringField(final, 'schema') !== 'healthmd.raw-snapshot.manifest' ||
        countField(final, 'version') !== 1n ||
        !hasFields(final, ['status', 'completedAt', 'duplicateCount', 'identityCollisionCount'])) {
      throw Error('android_raw_snapshot_v1_manifest');
    }
    const manifestId = getField(final, 'snapshotId');
    if (snapshotId === undefined || manifestId === undefined ||
        !await serdeJsonEqual(snapshotId, manifestId, options.yieldToHost)) {
      throw Error('android_raw_snapshot_v1_manifest');
    }
    if (countField(final, 'recordCount') !== recordCount || countField(final, 'issueCount') !== issueCount) {
      throw Error('android_raw_snapshot_v1_counts');
    }
    if (stringField(final, 'logicalChecksumSha256') !== logicalSha256) throw Error('android_raw_snapshot_v1_logical_checksum');
    if (binding && (stringField(final, 'status') !== binding.snapshotStatus || logicalSha256 !== binding.logicalSha256)) {
      throw Error('android_raw_snapshot_v1_request_binding');
    }
    const selectedWireTypes = selectedHealthConnectWireTypes(binding);
    if (selectedWireTypes) {
      for (const wire of observed.keys()) {
        if (!selectedWireTypes.has(wire)) throw Error('android_raw_snapshot_v1_record_selection');
      }
    }
    checkWireCounts(final, observed);
    checkTypeReports(final, observed, selectedWireTypes);
    const manifest = final;
    const [, manifestSha256] = await digest(sha256, sink => writeManifestPreimage(manifest, sink, options, nativeReceiver));
    if (manifestSha256 !== stringField(manifest, 'manifestChecksumSha256')) throw Error('android_raw_snapshot_v1_manifest_checksum');
    const field = getField(final, 'artifactChecksumSha256');
    if (field === undefined || (!nativeReceiver && field.kind !== 'null' &&
        (field.kind !== 'string' || !isDigest(field.value)))) {
      throw Error('android_raw_snapshot_v1_artifact_checksum');
    }
    // The native receiver binds the physical digest in its transfer manifest.
    const embedded = !nativeReceiver && field.kind === 'string' ? field.value : undefined;
    return { logicalSha256, embedded };
  });
  if ((expectedArtifactSha256 !== undefined && artifactSha256 !== expectedArtifactSha256) ||
      (embedded !== undefined && artifactSha256 !== embedded)) {
    throw Error('android_raw_snapshot_v1_artifact_checksum');
  }
  return { artifactSha256, logicalSha256 };
}
