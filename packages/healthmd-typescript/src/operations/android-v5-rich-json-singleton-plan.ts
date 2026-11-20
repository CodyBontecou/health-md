import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import type { Sha256Handle, ShadowSha256Port } from './android-frozen-daily-shadow.types.js';
import {
  androidV5SparseStepsProfile, identifyAndroidV5SparseStepsArtifact,
  type AndroidV5SparseStepsArtifact,
} from './internal/android-v5-sparse-steps.js';

const nativeFrames = {
  renderConfiguration: {
    length: 1199, sha256: 'e6f07424f061f6f60387d9fa057f66515c4b3307a9db90f16ac35c4ea4433e85',
  },
  renderBatch: {
    length: 72_555, sha256: '6ac1c8bff6f59d1ac619125814fd614ce090ce9fcfe5d081611f841a82d3881a',
  },
  semanticResult: {
    length: 41_563, sha256: '17251ae17379e773aa2ad73316b13c26c3e6ab9fb106c727ca86700cead23ccc',
  },
} as const;

const registryDigest = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
type NativeFrame = keyof typeof nativeFrames;
type FailureCode = 'invalid_request' | 'hash_unavailable';

export class AndroidV5RichJsonSingletonFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
    this.name = 'AndroidV5RichJsonSingletonFailure';
  }
}

export interface AndroidV5RichJsonSingletonPorts {
  readonly sha256: ShadowSha256Port;
  readonly yieldToHost: () => Promise<void>;
}

export interface AndroidV5RichJsonSingletonPlan {
  readonly schema: 'healthmd.artifact_plan';
  readonly artifact_plan_version: 1;
  readonly request_id: string;
  readonly session_id: string;
  readonly profile: typeof androidV5SparseStepsProfile;
  readonly items: readonly [AndroidV5SparseStepsArtifact<'application/json'>];
  readonly total_byte_count: number;
}

function invalid(): never {
  throw new AndroidV5RichJsonSingletonFailure('invalid_request');
}

function object(value: JsonValue | undefined): ReadonlyMap<string, JsonValue> {
  if (value?.kind !== 'object') invalid();
  const fields = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (fields.has(entry.key)) invalid();
    fields.set(entry.key, entry.value);
  }
  return fields;
}

function array(value: JsonValue | undefined): readonly JsonValue[] {
  if (value?.kind !== 'array') invalid();
  return value.items;
}

function only(value: JsonValue | undefined): JsonValue {
  const items = array(value);
  if (items.length !== 1 || items[0] === undefined) invalid();
  return items[0];
}

function string(value: JsonValue | undefined): string {
  if (value?.kind !== 'string') invalid();
  return value.value;
}

function expectFields(fields: ReadonlyMap<string, JsonValue>, expected: Readonly<Record<string, string | number | boolean | null>>): void {
  for (const [key, value] of Object.entries(expected)) {
    const actual = fields.get(key);
    switch (typeof value) {
      case 'string':
        if (actual?.kind !== 'string' || actual.value !== value) invalid();
        break;
      case 'number':
        if (actual?.kind !== 'number' || actual.lexeme !== String(value)) invalid();
        break;
      case 'boolean':
        if (actual?.kind !== 'boolean' || actual.value !== value) invalid();
        break;
      case 'object':
        if (actual?.kind !== 'null') invalid();
    }
  }
}

function utf8(value: string): Uint8Array {
  const bytes = encodeUtf8(value);
  if (!bytes) invalid();
  return bytes;
}

function snapshot(name: NativeFrame, bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== nativeFrames[name].length) invalid();
  return new Uint8Array(bytes);
}

async function readFrame(
  name: NativeFrame, bytes: Uint8Array, ports: AndroidV5RichJsonSingletonPorts,
): Promise<ReadonlyMap<string, JsonValue>> {
  let handle: Sha256Handle | undefined;
  let digest: string;
  try {
    handle = await ports.sha256.create();
    for (let offset = 0; offset < bytes.length; offset += 65_536) {
      await ports.sha256.update(handle, bytes.slice(offset, offset + 65_536));
    }
    digest = await ports.sha256.finish(handle);
    handle = undefined;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) throw new Error('Unusable frame digest');
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  } finally {
    if (handle !== undefined) {
      try { await ports.sha256.discard(handle); } catch { /* Host disposal owns unreleased handles. */ }
    }
  }
  if (digest !== nativeFrames[name].sha256) invalid();
  const parsed = await losslessJson.parse(bytes, {
    maximumBytes: nativeFrames[name].length,
    yieldToHost: ports.yieldToHost,
  });
  if (!parsed.ok) invalid();
  return object(parsed.value);
}

function verifyPresentationKeys(
  semanticDay: ReadonlyMap<string, JsonValue>, renderDay: ReadonlyMap<string, JsonValue>,
  documents: ReadonlyMap<string, JsonValue>,
): void {
  const outputKeys = array(documents.get('semantic_output_keys')).map(string);
  const uniqueKeys = new Set(outputKeys);
  const semanticValues = array(semanticDay.get('values'));
  const renderMetrics = array(renderDay.get('metrics'));
  if (outputKeys.length !== 148 || uniqueKeys.size !== 148 || semanticValues.length !== 148 || renderMetrics.length !== 148) invalid();
  const semanticKeys = new Set(semanticValues.map(value => string(object(value).get('output_key'))));
  const renderKeys = new Set(renderMetrics.map(value => string(object(value).get('output_key'))));
  if (outputKeys.some(key => !semanticKeys.has(key) || !renderKeys.has(key))) invalid();
}

function orderedObject(fields: ReadonlyMap<string, JsonValue>): ReadonlyMap<string, JsonValue> {
  if (fields.size !== 2 || string(fields.get('value_type')) !== 'object') invalid();
  const ordered = new Map<string, JsonValue>();
  for (const entry of array(fields.get('entries'))) {
    const pair = object(entry);
    const key = string(pair.get('key'));
    const value = pair.get('value');
    if (pair.size !== 2 || value === undefined || ordered.has(key)) invalid();
    ordered.set(key, value);
  }
  return ordered;
}

function renderOrderedJson(value: JsonValue | undefined, indent: number): string {
  if (indent > 64) invalid();
  const fields = object(value);
  const payload = fields.get('value');
  const type = string(fields.get('value_type'));
  if (fields.size !== (type === 'null' ? 1 : 2)) invalid();
  const prefix = '    '.repeat(indent + 1);
  const suffix = '\n' + '    '.repeat(indent);
  switch (type) {
    case 'null': return 'null';
    case 'string': return JSON.stringify(string(payload));
    case 'boolean':
      if (payload?.kind !== 'boolean') invalid();
      return payload.value ? 'true' : 'false';
    case 'number': {
      const decimal = string(fields.get('decimal'));
      if (decimal.length > 64 || exactScalars.parseSerdeNumber(decimal) === undefined) invalid();
      return decimal;
    }
    case 'array': {
      const items = array(fields.get('items'));
      if (items.length === 0) return '[]';
      return '[\n' + items.map(item => prefix + renderOrderedJson(item, indent + 1)).join(',\n') + suffix + ']';
    }
    case 'object': {
      const entries = orderedObject(fields);
      if (entries.size === 0) return '{}';
      return '{\n' + Array.from(entries, ([key, item]) =>
        prefix + JSON.stringify(key) + ': ' + renderOrderedJson(item, indent + 1)).join(',\n') + suffix + '}';
    }
    default: invalid();
  }
}

/** Private synthetic replay of one exact native-custody cohort. Native supplies the completed semantic result
 * and the ordered Kotlin presentation tree. This operation only renders and identifies an in-memory artifact.
 * The pinned digest set is a fixture admission boundary, independent of native route or persisted engine authority.
 */
export async function planAndroidV5RichJsonSingleton(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: Readonly<Record<NativeFrame, Uint8Array>>,
): Promise<{ readonly plan: AndroidV5RichJsonSingletonPlan; readonly artifactBytes: Uint8Array }> {
  const configurationBytes = snapshot('renderConfiguration', frames.renderConfiguration);
  const batchBytes = snapshot('renderBatch', frames.renderBatch);
  const semanticBytes = snapshot('semanticResult', frames.semanticResult);
  const config = await readFrame('renderConfiguration', configurationBytes, ports);
  const batch = await readFrame('renderBatch', batchBytes, ports);
  const semantic = await readFrame('semanticResult', semanticBytes, ports);

  const requestId = string(config.get('request_id'));
  const sessionId = string(config.get('session_id'));
  expectFields(config, {
    schema: 'healthmd.render_session_config', render_input_version: 1, artifact_plan_version: 1,
    canonical_model_version: 1, registry_version: 1, registry_sha256: registryDigest,
    profile: androidV5SparseStepsProfile, profile_revision: 1, render_profile_revision: 2,
    calendar_time_zone: 'UTC', locale: 'en-US', unit_system: 'imperial', write_mode: 'overwrite',
    include_metadata: true, group_by_category: true, include_platform_extensions: false,
    raw_capture_status: 'not_requested', rollups: null, api: null,
  });
  if (string(only(config.get('formats'))) !== 'json') invalid();
  expectFields(batch, {
    schema: 'healthmd.render_input', render_input_version: 1, session_id: sessionId, batch_index: 0, final_batch: true,
  });
  expectFields(semantic, {
    schema: 'healthmd.semantic_result', semantic_input_version: 1, canonical_model_version: 1,
    core_api_version: 3, session_id: sessionId, next_batch_index: 1, state: 'completed',
    profile: androidV5SparseStepsProfile, profile_revision: 1, registry_sha256: registryDigest,
    records_accepted: 148, records_filtered: 10,
  });

  const renderDay = object(only(batch.get('days')));
  const semanticDay = object(only(semantic.get('days')));
  const date = string(renderDay.get('owner_date'));
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) invalid();
  expectFields(semanticDay, { owner_date: date });
  const paths = object(config.get('paths'));
  expectFields(paths, { base_directory: 'health', filename_template: date, folder_template: '' });
  expectFields(object(paths.get('format_folders')), { json: '' });
  const documents = object(renderDay.get('profile_documents'));
  expectFields(documents, { markdown_body: null, csv_rows: null });
  verifyPresentationKeys(semanticDay, renderDay, documents);

  const root = orderedObject(object(documents.get('json_root')));
  expectFields(object(root.get('date')), { value_type: 'string', value: date });
  expectFields(object(root.get('type')), { value_type: 'string', value: 'health-data' });
  expectFields(object(root.get('units')), { value_type: 'string', value: 'imperial' });
  expectFields(object(root.get('schemaProfile')), { value_type: 'string', value: 'android-analytical-v5' });
  expectFields(object(root.get('schemaVersion')), { value_type: 'number', decimal: '5' });
  const artifactBytes = utf8(renderOrderedJson(documents.get('json_root'), 0));
  if (artifactBytes.length > 16_384) invalid();
  let artifact: AndroidV5RichJsonSingletonPlan['items'][0];
  try {
    artifact = await identifyAndroidV5SparseStepsArtifact(
      { requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) },
      'health/' + date + '.json', 'application/json', artifactBytes, ports.sha256,
    );
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  }
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 1,
      request_id: requestId,
      session_id: sessionId,
      profile: androidV5SparseStepsProfile,
      items: [artifact],
      total_byte_count: artifactBytes.length,
    },
    artifactBytes,
  };
}
