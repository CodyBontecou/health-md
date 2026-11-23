import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { compareAgentDataInstants, formatAgentDataUtcInstant, parseAgentDataStoredDate,
  parseAgentDataStoredInstant } from '../../domain/agent-data-time.js';
import { exactScalars } from '../../encoding/numbers.js';
import { deriveAgentDataSourceIndex } from '../../operations/agent-data-source-index.js';
import { scanImportSources } from './agent-data-import-filesystem.mjs';

const compareText = exactScalars.compareStrings;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fullVersion = value => value === undefined ? null : String(value);
const compareInteger = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function compareOptional(left, right, compare) {
  if (left === undefined) return right === undefined ? 0 : -1;
  return right === undefined ? 1 : compare(left, right);
}

export async function scanAgentDataDirectory(root, source) {
  const files = await scanImportSources(root, source);
  files.sort((a, b) => compareText(a.relativePath, b.relativePath));
  const digest = createHash('sha256').update('healthmd.agent-data.directory-fingerprint.v1\n');
  const fields = Buffer.alloc(32);
  for (const file of files) {
    const path = Buffer.from(file.relativePath);
    const nanos = file.modifiedNanos < 0n ? 0n : file.modifiedNanos;
    fields.writeBigUInt64BE(BigInt(path.length), 0);
    fields.writeBigUInt64BE(file.byteCount, 8);
    fields.writeBigUInt64BE(nanos >> 64n, 16);
    fields.writeBigUInt64BE(BigInt.asUintN(64, nanos), 24);
    digest.update(fields.subarray(0, 8)).update(path).update(fields.subarray(8));
  }
  return { files, fingerprint: digest.digest('hex') };
}

function compareMetrics(left, right) {
  for (let at = 0; at < Math.min(left.length, right.length); at++) {
    const order = compareText(left[at], right[at]);
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

function compareLocators(left, right) {
  if (left.type !== right.type) return left.type === 'json_pointer' ? -1 : 1;
  return left.type === 'json_pointer' ? compareText(left.pointer, right.pointer) : left.line - right.line;
}

function compareRecords(a, b) {
  return compareOptional(a.date, b.date, compareInteger) || compareOptional(a.start, b.start, compareAgentDataInstants) ||
    compareMetrics(a.entry.metric_ids, b.entry.metric_ids) || compareText(a.entry.source_id, b.entry.source_id) ||
    compareText(a.entry.artifact_id, b.entry.artifact_id) || compareLocators(a.entry.locator, b.entry.locator);
}

function record(row) {
  const date = row.owner_date === null ? undefined : parseAgentDataStoredDate(row.owner_date);
  const start = row.start_time === null ? undefined : parseAgentDataStoredInstant(row.start_time);
  const end = row.end_time === null ? undefined : parseAgentDataStoredInstant(row.end_time);
  return { date: date?.days, start, entry: {
    record_id: row.record_id, artifact_id: row.artifact_id, locator: row.locator, metric_ids: row.metric_ids,
    source_id: row.source_id, source_schema: row.source_schema,
    source_schema_version: row.source_schema_version_decimal === null ? null : BigInt(row.source_schema_version_decimal),
    detail_level: row.detail_level, owner_date: date?.text ?? null,
    start_time: start ? formatAgentDataUtcInstant(start) : null, end_time: end ? formatAgentDataUtcInstant(end) : null,
    capture_status: row.capture_status,
  } };
}

function artifact(row) {
  // Field order is part of the native revision transcript.
  return {
    artifact_id: row.artifact_id, relative_path: row.relative_path, byte_count: BigInt(row.byte_count_decimal),
    media_type: row.media_type, physical_format: row.physical_format,
    schemas: row.schemas.map(value => ({ schema: value.schema,
      schema_version: value.schema_version_decimal === null ? null : BigInt(value.schema_version_decimal) })),
    capture_status: row.capture_status, detail_levels: row.detail_levels, record_count: BigInt(row.record_count_decimal),
  };
}

export function serializeAgentDataDirectoryIndex(value) {
  return JSON.stringify(value, (_key, entry) => typeof entry === 'bigint' ? JSON.rawJSON(String(entry)) : entry);
}

/** Build the native v1 cache from one bound scan, then require the same filesystem revision. */
export async function buildAgentDataDirectoryIndex(root, source, admitted) {
  const artifacts = new Map();
  const records = [];
  let ignored = 0;
  let invalid = 0;
  for (const file of admitted.files) {
    const bytes = await file.read().catch(() => undefined);
    if (!bytes) {
      invalid++;
      continue;
    }
    const result = await deriveAgentDataSourceIndex(file.relativePath, file.format, bytes, async value => sha256(value),
      yieldToHost, fullVersion);
    if (result.status === 'invalid') invalid++;
    else if (result.status === 'ignored' || artifacts.has(result.artifact.artifact_id)) ignored++;
    else {
      artifacts.set(result.artifact.artifact_id, artifact(result.artifact));
      for (const row of result.records) records.push(record(row));
    }
  }
  const { fingerprint } = admitted;
  if ((await scanAgentDataDirectory(root, source)).fingerprint !== fingerprint) {
    throw Error('the Agent Data directory changed during indexing');
  }
  const sortedArtifacts = [...artifacts.values()].sort((a, b) => compareText(a.artifact_id, b.artifact_id));
  const sortedRecords = records.sort(compareRecords).map(row => row.entry);
  const revision = sha256(serializeAgentDataDirectoryIndex([fingerprint, sortedArtifacts, sortedRecords, ignored, invalid]));
  return {
    schema: 'healthmd.agent_data_index', schema_version: 1, source_fingerprint: fingerprint, index_revision: revision,
    artifacts: sortedArtifacts, records: sortedRecords, ignored_file_count: ignored, invalid_artifact_count: invalid,
  };
}
