import { parseAgentDataStoredDate } from '../domain/agent-data-time.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { renderFragments } from '../render/android-frozen-v4-format.js';
import { a, array as renderArray, b, fields, get, object as renderObject, t } from '../render/android-frozen-v4-model.js';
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

const nativePairFrames = {
  ...nativeFrames,
  renderConfiguration: {
    length: 1205, sha256: '55d51c9fc7615b47232cc3fc55040318152ede81d97e6023f13d6f39e96916ce',
  },
  renderBatch: {
    length: 89_732, sha256: 'e76b485c953c01cefb55cf26ba36f2e5d542a948d3f401627d4e4a020ec5e835',
  },
} as const;

const nativeFourFormatFrames = {
  ...nativeFrames,
  renderConfiguration: {
    length: 1233, sha256: '1d66e0afefd95042e03b89604775470adc0a7cb752b5d28a68d87d7064433b21',
  },
  renderBatch: {
    length: 94_887, sha256: 'd26a5f5d633595952b49d32f155aa6c4c3578536a3de26bdc4ae027d62bc1af6',
  },
} as const;

const measuredStepsBodyFrames = {
  renderConfiguration: nativeFrames.renderConfiguration,
  renderBatch: {
    length: 2_239, sha256: 'ca6d43e821739c8c9a463ec0c0fb2882dc68cfacad7944ca114346a21bddfbd8',
  },
  semanticResult: {
    length: 1_478, sha256: 'd217825b7769c601628d3ed2ca9013aedbaa651ed36089c65b302407e94ddc9e',
  },
} as const;

const measuredStepsBodyKeys = ['steps', 'weight_kg', 'height_m', 'bmi'] as const;
const fourFormatOrder = ['markdown', 'obsidian_bases', 'json', 'csv'] as const;
type RichFormat = typeof fourFormatOrder[number];
export type RichUnits = 'imperial' | 'metric';
function measuredSelections(units: RichUnits, rows: ReadonlyArray<readonly [number, number, number, number]>) {
  return Object.freeze(rows.map(([mask, renderConfiguration, original, following]) => Object.freeze({
    mask, units,
    formats: Object.freeze(fourFormatOrder.filter((_, index) => (mask & (1 << index)) !== 0)),
    shapes: Object.freeze([
      Object.freeze({ renderConfiguration, renderBatch: original, semanticResult: 41_564 }),
      Object.freeze({ renderConfiguration, renderBatch: following, semanticResult: 41_563 }),
    ]),
  })));
}
export const androidV5MeasuredRichSelections = Object.freeze([
  ...measuredSelections('imperial', [
    [1, 1213, 51_065, 51_062], [2, 1219, 43_130, 43_128], [5, 1220, 77_711, 77_707],
    [6, 1226, 72_556, 72_553], [7, 1237, 77_711, 77_707], [9, 1219, 68_242, 68_238],
    [10, 1225, 63_087, 63_084], [11, 1236, 68_242, 68_238], [13, 1226, 94_888, 94_883],
    [14, 1232, 89_733, 89_729],
  ]),
  ...measuredSelections('metric', [
    [1, 1211, 50_934, 50_931], [2, 1217, 42_996, 42_994], [3, 1228, 50_934, 50_931],
    [4, 1207, 72_422, 72_419], [5, 1218, 77_580, 77_576], [6, 1224, 72_422, 72_419],
    [7, 1235, 77_580, 77_576], [8, 1206, 62_946, 62_943], [9, 1217, 68_104, 68_100],
    [10, 1223, 62_946, 62_943], [11, 1234, 68_104, 68_100], [12, 1213, 89_592, 89_588],
    [13, 1224, 94_750, 94_745], [14, 1230, 89_592, 89_588], [15, 1241, 94_750, 94_745],
  ]),
]);
type RichScope = 'rich-json' | 'rich-csv' | 'rich-json-csv' | 'measured-steps-body-json' |
  'rich-kotlin-four-formats' | 'rich-kotlin-markdown-bases';
const registryDigest = '56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99';
type NativeFrame = keyof typeof nativeFrames;
type FrameIdentity = { readonly length: number; readonly sha256: string };
type FrameIdentities = Readonly<Record<NativeFrame, FrameIdentity>>;
const nativeSizedFrameNames = ['renderConfiguration', 'renderBatch', 'semanticResult'] as const;
type RichFrames = Readonly<Record<NativeFrame, Uint8Array>>;
const liveFrameLengths = Object.freeze({
  renderConfiguration: 1215, renderBatch: 89_733, semanticResult: 41_564,
} as const);
const secondNativePairSizes = Object.freeze({
  renderConfiguration: 1215, renderBatch: 89_729, semanticResult: 41_563,
} as const);
export const androidV5RichJsonCsvFrameSizes = Object.freeze([liveFrameLengths, secondNativePairSizes]);
export const androidV5RichJsonFrameSizes = Object.freeze([
  Object.freeze({ renderConfiguration: 1209, renderBatch: 72_556, semanticResult: 41_564 }),
  Object.freeze({ renderConfiguration: 1209, renderBatch: 72_553, semanticResult: 41_563 }),
]);
export const androidV5RichCsvFrameSizes = Object.freeze([
  Object.freeze({ renderConfiguration: 1208, renderBatch: 63_087, semanticResult: 41_564 }),
  Object.freeze({ renderConfiguration: 1208, renderBatch: 63_084, semanticResult: 41_563 }),
]);
export const androidV5FourFormatFrameSizes = Object.freeze([
  Object.freeze({ renderConfiguration: 1243, renderBatch: 94_888, semanticResult: 41_564 }),
  Object.freeze({ renderConfiguration: 1243, renderBatch: 94_883, semanticResult: 41_563 }),
]);
export const androidV5MarkdownBasesFrameSizes = Object.freeze([
  Object.freeze({ renderConfiguration: 1230, renderBatch: 51_065, semanticResult: 41_564 }),
  Object.freeze({ renderConfiguration: 1230, renderBatch: 51_062, semanticResult: 41_563 }),
]);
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

export interface AndroidV5RichJsonCsvPlan extends Omit<AndroidV5RichJsonSingletonPlan, 'items'> {
  readonly items: readonly [
    AndroidV5SparseStepsArtifact<'application/json'>,
    AndroidV5SparseStepsArtifact<'text/csv; charset=utf-8'>,
  ];
}

type AndroidV5RichCsvPlan = Omit<AndroidV5RichJsonSingletonPlan, 'items'> & {
  readonly items: readonly [AndroidV5SparseStepsArtifact<'text/csv; charset=utf-8'>];
};

type MarkdownMediaType = 'text/markdown; charset=utf-8';
export interface AndroidV5RichKotlinPlan extends Omit<AndroidV5RichJsonSingletonPlan, 'items'> {
  readonly items: readonly [
    AndroidV5SparseStepsArtifact<MarkdownMediaType>,
    AndroidV5SparseStepsArtifact<MarkdownMediaType>,
    ...AndroidV5RichJsonCsvPlan['items'],
  ];
}

export interface AndroidV5BoundRichJsonCsvBinding {
  readonly requestId: string;
  readonly sessionId: string;
  readonly ownerDate: string;
  readonly frameSha256: Readonly<Record<NativeFrame, string>>;
}

export interface AndroidV5NativeSizedRichJsonCsvBinding extends AndroidV5BoundRichJsonCsvBinding {
  readonly frameByteLength: Readonly<Record<NativeFrame, number>>;
}

function invalid(): never {
  throw new AndroidV5RichJsonSingletonFailure('invalid_request');
}

function validateRichPath(path: string): void {
  // The closed v5 bundle loads whole modules. Keep the native renderer's
  // relative-path rules here without bundling the full frozen renderer.
  if (!path || utf8(path).length > 4_096 || /^[a-zA-Z]:/u.test(path) || /[\\{}\u0000-\u001f\u007f-\u009f]/u.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) invalid();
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

function snapshot(identity: FrameIdentity, bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== identity.length) invalid();
  return new Uint8Array(bytes);
}

function readFrame(
  identity: FrameIdentity, bytes: Uint8Array, ports: AndroidV5RichJsonSingletonPorts, mode?: 'read' | 'parse',
): Promise<JsonValue>;
function readFrame(
  identity: FrameIdentity, bytes: Uint8Array, ports: AndroidV5RichJsonSingletonPorts, mode: 'verify',
): Promise<void>;
async function readFrame(
  identity: FrameIdentity, bytes: Uint8Array, ports: AndroidV5RichJsonSingletonPorts,
  mode: 'read' | 'verify' | 'parse' = 'read',
): Promise<JsonValue | void> {
  if (mode !== 'parse') {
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
    if (digest !== identity.sha256) invalid();
  }
  if (mode === 'verify') return;
  const parsed = await losslessJson.parse(bytes, {
    maximumBytes: identity.length,
    yieldToHost: ports.yieldToHost,
  });
  if (!parsed.ok) invalid();
  return parsed.value;
}

function verifyPresentationKeys(
  semanticDay: ReadonlyMap<string, JsonValue>, renderDay: ReadonlyMap<string, JsonValue>,
  documents: ReadonlyMap<string, JsonValue>, count: number, requiredKeys?: readonly string[],
  hasDocumentProjection = true,
): void {
  const outputKeys = array(documents.get('semantic_output_keys')).map(string);
  const uniqueKeys = new Set(outputKeys);
  const semanticValues = array(semanticDay.get('values'));
  const renderMetrics = array(renderDay.get('metrics'));
  const semanticKeys = new Set(semanticValues.map(value => string(object(value).get('output_key'))));
  const renderKeys = new Set(renderMetrics.map(value => string(object(value).get('output_key'))));
  if (!hasDocumentProjection) {
    if (outputKeys.length !== 0 || semanticValues.length !== count || renderMetrics.length !== count ||
        semanticKeys.size !== count || renderKeys.size !== count || [...semanticKeys].some(key => !renderKeys.has(key))) invalid();
    return;
  }
  if (outputKeys.length !== count || uniqueKeys.size !== count || semanticValues.length !== count || renderMetrics.length !== count ||
      requiredKeys?.some(key => !uniqueKeys.has(key))) invalid();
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

function bindingField(record: object, name: string): unknown {
  const field = Object.getOwnPropertyDescriptor(record, name);
  if (field === undefined || !Object.hasOwn(field, 'value')) invalid();
  return field.value;
}

function bindingDigest(record: object, name: NativeFrame): string {
  const digest = bindingField(record, name);
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) invalid();
  return digest;
}

function snapshotNativeBinding(
  binding: AndroidV5BoundRichJsonCsvBinding, expectedFields = 4,
): AndroidV5BoundRichJsonCsvBinding {
  if (!binding || typeof binding !== 'object' || Reflect.ownKeys(binding).length !== expectedFields) invalid();
  const requestId = bindingField(binding, 'requestId');
  const sessionId = bindingField(binding, 'sessionId');
  const ownerDate = bindingField(binding, 'ownerDate');
  const frameSha256 = bindingField(binding, 'frameSha256');
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
  if (typeof requestId !== 'string' || typeof sessionId !== 'string' ||
      !uuid.test(requestId) || !uuid.test(sessionId) || requestId === sessionId ||
      typeof ownerDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(ownerDate) ||
      ownerDate.startsWith('0000-') || parseAgentDataStoredDate(ownerDate)?.text !== ownerDate) invalid();
  if (!frameSha256 || typeof frameSha256 !== 'object' || Reflect.ownKeys(frameSha256).length !== 3) invalid();
  return {
    requestId, sessionId, ownerDate,
    frameSha256: {
      renderConfiguration: bindingDigest(frameSha256, 'renderConfiguration'),
      renderBatch: bindingDigest(frameSha256, 'renderBatch'),
      semanticResult: bindingDigest(frameSha256, 'semanticResult'),
    },
  };
}

function nativeSizedLength(lengths: object, name: NativeFrame): number {
  const length = bindingField(lengths, name);
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1) invalid();
  return length;
}

function nativeSizedIdentities(
  lengths: unknown, binding: AndroidV5BoundRichJsonCsvBinding,
  shapes: readonly Readonly<Record<NativeFrame, number>>[],
): FrameIdentities {
  if (!lengths || typeof lengths !== 'object' || Reflect.ownKeys(lengths).length !== 3) invalid();
  const declared = {
    renderConfiguration: nativeSizedLength(lengths, 'renderConfiguration'),
    renderBatch: nativeSizedLength(lengths, 'renderBatch'),
    semanticResult: nativeSizedLength(lengths, 'semanticResult'),
  };
  // Admit the envelopes measured by the owning native writer. Each accepted
  // tuple is a complete bound; do not mix lengths from independently measured days.
  if (!shapes.some(shape =>
    nativeSizedFrameNames.every(name => shape[name] === declared[name]))) invalid();
  return {
    renderConfiguration: { length: declared.renderConfiguration, sha256: binding.frameSha256.renderConfiguration },
    renderBatch: { length: declared.renderBatch, sha256: binding.frameSha256.renderBatch },
    semanticResult: { length: declared.semanticResult, sha256: binding.frameSha256.semanticResult },
  };
}

function snapshotNativeSizedFrames(frames: RichFrames, identity: FrameIdentities): RichFrames {
  if (!frames || typeof frames !== 'object' || Reflect.ownKeys(frames).length !== 3) invalid();
  const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')?.get;
  function frame(name: NativeFrame): Uint8Array {
    const value = bindingField(frames, name);
    const expected = identity[name].length;
    if (!ArrayBuffer.isView(value) || !(value instanceof Uint8Array) || byteLength?.call(value) !== expected) invalid();
    const owned = new Uint8Array(expected);
    try {
      // Fixed storage and intrinsic typed-array copying ignore caller properties.
      owned.set(value);
    } catch {
      invalid();
    }
    return owned;
  }
  return { renderConfiguration: frame('renderConfiguration'), renderBatch: frame('renderBatch'),
    semanticResult: frame('semanticResult') };
}

export const defaultAndroidV5Presentation = { includeMetadata: true, groupByCategory: true } as const;
export type AndroidV5Presentation = {
  readonly includeMetadata: boolean;
  readonly groupByCategory: boolean;
  readonly displayDate?: string | undefined;
};

async function prepareRichDay(
  ports: AndroidV5RichJsonSingletonPorts, frames: RichFrames, scope: RichScope,
  binding?: AndroidV5BoundRichJsonCsvBinding, nativeSized?: FrameIdentities,
  selection?: readonly RichFormat[],
  units: RichUnits = 'imperial',
  bounded = false,
  calendarTimeZone = 'UTC',
  presentation: AndroidV5Presentation = defaultAndroidV5Presentation,
) {
  const pair = scope === 'rich-json-csv';
  const csvOnly = scope === 'rich-csv';
  const fourFormats = scope === 'rich-kotlin-four-formats';
  const markdownBases = scope === 'rich-kotlin-markdown-bases';
  const expectedFormats = selection ?? (fourFormats ? fourFormatOrder : markdownBases ? fourFormatOrder.slice(0, 2)
    : pair ? ['json', 'csv'] : [csvOnly ? 'csv' : 'json']);
  const includesMarkdown = expectedFormats.includes('markdown');
  const includesCsv = expectedFormats.includes('csv');
  const measured = scope === 'measured-steps-body-json';
  const expectedRecordCount = measured ? measuredStepsBodyKeys.length : 148;
  const identity = nativeSized ?? (fourFormats ? nativeFourFormatFrames : measured ? measuredStepsBodyFrames :
    binding === undefined ? (pair ? nativePairFrames : nativeFrames) : {
      renderConfiguration: { length: liveFrameLengths.renderConfiguration, sha256: binding.frameSha256.renderConfiguration },
      renderBatch: { length: liveFrameLengths.renderBatch, sha256: binding.frameSha256.renderBatch },
      semanticResult: { length: liveFrameLengths.semanticResult, sha256: binding.frameSha256.semanticResult },
    });
  const verifyBeforeParse = nativeSized !== undefined || measured || fourFormats;
  const owned = !verifyBeforeParse ? {
    renderConfiguration: snapshot(identity.renderConfiguration, frames.renderConfiguration),
    renderBatch: snapshot(identity.renderBatch, frames.renderBatch),
    semanticResult: snapshot(identity.semanticResult, frames.semanticResult),
  } : snapshotNativeSizedFrames(frames, identity);
  // No grammar or cooperative parser work is exposed before all measured frame digests match.
  if (verifyBeforeParse) {
    for (const name of nativeSizedFrameNames) await readFrame(identity[name], owned[name], ports, 'verify');
  }
  const mode = verifyBeforeParse ? 'parse' : 'read';
  const configValue = await readFrame(identity.renderConfiguration, owned.renderConfiguration, ports, mode);
  const config = object(configValue);
  const batch = object(await readFrame(identity.renderBatch, owned.renderBatch, ports, mode));
  const semantic = object(await readFrame(identity.semanticResult, owned.semanticResult, ports, mode));

  const requestId = string(config.get('request_id'));
  const sessionId = string(config.get('session_id'));
  if (binding !== undefined && (requestId !== binding.requestId || sessionId !== binding.sessionId)) invalid();
  expectFields(config, {
    schema: 'healthmd.render_session_config', render_input_version: 1, artifact_plan_version: 1,
    canonical_model_version: 1, registry_version: 1, registry_sha256: registryDigest,
    profile: androidV5SparseStepsProfile, profile_revision: 1, render_profile_revision: 2,
    calendar_time_zone: calendarTimeZone, locale: 'en-US', unit_system: units, write_mode: 'overwrite',
    include_metadata: presentation.includeMetadata, group_by_category: presentation.groupByCategory,
    include_platform_extensions: false,
    raw_capture_status: 'not_requested', rollups: null, api: null,
  });
  const formats = array(config.get('formats')).map(string);
  if (formats.length !== expectedFormats.length || expectedFormats.some((format, index) => format !== formats[index])) invalid();
  expectFields(batch, {
    schema: 'healthmd.render_input', render_input_version: 1, session_id: sessionId, batch_index: 0, final_batch: true,
  });
  expectFields(semantic, {
    schema: 'healthmd.semantic_result', semantic_input_version: 1, canonical_model_version: 1,
    core_api_version: 3, session_id: sessionId, next_batch_index: 1, state: 'completed',
    profile: androidV5SparseStepsProfile, profile_revision: 1, registry_sha256: registryDigest,
  });
  const recordCount = bounded ? boundedCount(semantic.get('records_accepted'), 1, 512) : expectedRecordCount;
  if (bounded) boundedCount(semantic.get('records_filtered'), 0, 512);
  else expectFields(semantic, { records_accepted: recordCount, records_filtered: measured ? 0 : 10 });

  const renderDayValue = only(batch.get('days'));
  const renderDay = object(renderDayValue);
  const semanticDay = object(only(semantic.get('days')));
  const date = string(renderDay.get('owner_date'));
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date) || (binding !== undefined && date !== binding.ownerDate)) invalid();
  expectFields(semanticDay, { owner_date: date });
  const displayDate = presentation.displayDate ?? date;
  const paths = object(config.get('paths'));
  expectFields(paths, { folder_template: '' });
  const directory = string(paths.get('base_directory'));
  const filename = string(paths.get('filename_template'));
  if (!bounded && (directory !== 'health' || filename !== date)) invalid();
  if (filename.includes('/')) invalid();
  validateRichPath(filename);
  if (directory !== '') validateRichPath(directory);
  const formatFolders = object(paths.get('format_folders'));
  for (const format of expectedFormats) expectFields(formatFolders, { [format]: '' });
  if (expectedFormats.includes('obsidian_bases')) expectFields(paths, { bases_suffix: '-bases' });
  const documents = object(renderDay.get('profile_documents'));
  if (includesMarkdown) {
    const markdownConfig = object(config.get('markdown'));
    const template = markdownConfig.get('custom_template');
    const custom = bounded && template?.kind === 'string';
    if (!custom) expectFields(markdownConfig, { custom_template: null });
    const markdown = object(documents.get('markdown_body'));
    const trailing = markdown.get('trailing_newline');
    if (trailing?.kind !== 'boolean' || (!custom && !trailing.value)) invalid();
    const lines = array(markdown.get('lines')).map(string);
    // Custom templates may place the display date anywhere or omit it. Render
    // the native body already bound to this capture and compare the entire plan.
    if (!custom && presentation.displayDate !== undefined && !lines.includes(`# Health Data — ${displayDate}`)) invalid();
  } else {
    expectFields(documents, { markdown_body: null });
  }
  if (includesCsv) {
    const rows = array(documents.get('csv_rows'));
    if (bounded ? rows.length < 1 || rows.length > 512 : rows.length !== 231) invalid();
    for (const row of rows) {
      const fields = object(row);
      const cells = array(fields.get('cells'));
      if (fields.size !== 1 || cells.length !== 6 || cells.some(cell => cell.kind !== 'string')) invalid();
      if (presentation.displayDate !== undefined && string(cells[0]) !== displayDate) invalid();
    }
  } else {
    expectFields(documents, { csv_rows: null });
  }
  verifyPresentationKeys(semanticDay, renderDay, documents, recordCount, measured ? measuredStepsBodyKeys : undefined,
    expectedFormats.length !== 1 || expectedFormats[0] !== 'obsidian_bases');

  return {
    identity: { requestIdBytes: utf8(requestId), sessionIdBytes: utf8(sessionId) },
    relativeStem: directory === '' ? filename : `${directory}/${filename}`,
    plan: {
      schema: 'healthmd.artifact_plan' as const,
      artifact_plan_version: 1 as const,
      request_id: requestId,
      session_id: sessionId,
      profile: androidV5SparseStepsProfile,
    } as const,
    configValue,
    renderDayValue,
    documents,
    date,
    displayDate,
  };
}

function boundedCount(value: JsonValue | undefined, minimum: number, maximum: number): number {
  if (value?.kind !== 'number' || !/^(0|[1-9][0-9]*)$/u.test(value.lexeme)) invalid();
  const count = Number(value.lexeme);
  if (count < minimum || count > maximum) invalid();
  return count;
}

async function prepareRichJson(...args: Parameters<typeof prepareRichDay>) {
  const day = await prepareRichDay(...args);
  const scope = args[2];
  const artifactBytes = scope === 'rich-csv'
    ? renderCsvOnly(day.configValue, day.renderDayValue, day.documents)
    : renderJsonDocument(day.documents, day.date, scope === 'measured-steps-body-json');
  if (artifactBytes.length > 16_384) invalid();
  return { ...day, artifactBytes };
}

function renderCsvOnly(config: JsonValue, day: JsonValue, documents: ReadonlyMap<string, JsonValue>): Uint8Array {
  expectFields(documents, { json_root: null });
  return utf8(Array.from(renderFragments(config, day, 'csv', exactScalars)).join(''));
}

function renderJsonDocument(
  documents: ReadonlyMap<string, JsonValue>, date: string, measured: boolean, units: RichUnits = 'imperial',
): Uint8Array {
  const root = orderedObject(object(documents.get('json_root')));
  expectFields(object(root.get('date')), { value_type: 'string', value: date });
  expectFields(object(root.get('type')), { value_type: 'string', value: 'health-data' });
  expectFields(object(root.get('units')), { value_type: 'string', value: units });
  expectFields(object(root.get('schemaProfile')), { value_type: 'string', value: 'android-analytical-v5' });
  expectFields(object(root.get('schemaVersion')), { value_type: 'number', decimal: '5' });
  if (measured) verifyMeasuredJsonShape(root);
  return utf8(renderOrderedJson(documents.get('json_root'), 0));
}

function verifyMeasuredJsonShape(root: ReadonlyMap<string, JsonValue>): void {
  function numbers(value: JsonValue | undefined, keys: readonly string[]): void {
    const fields = orderedObject(object(value));
    const observed = Array.from(fields.keys());
    if (observed.length !== keys.length || keys.some((key, index) => observed[index] !== key)) invalid();
    for (const field of fields.values()) expectFields(object(field), { value_type: 'number' });
  }
  const keys = ['date', 'type', 'units', 'schemaProfile', 'schemaVersion', 'activity', 'body'];
  const observed = Array.from(root.keys());
  if (observed.length !== keys.length || keys.some((key, index) => observed[index] !== key)) invalid();
  numbers(root.get('activity'), ['steps']);
  numbers(root.get('body'), ['weight', 'height', 'bmi']);
}

/** Private synthetic replay of one exact native-custody cohort. Native supplies the completed semantic result
 * and the ordered Kotlin presentation tree. This operation only renders and identifies an in-memory artifact.
 * The pinned digest set is a fixture admission boundary, independent of native route or persisted engine authority.
 */
export async function planAndroidV5RichJsonSingleton(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
): Promise<{ readonly plan: AndroidV5RichJsonSingletonPlan; readonly artifactBytes: Uint8Array }> {
  return renderJsonSingleton(ports, frames, 'rich-json');
}

/** Offline comparison of the one measured native Steps/body JSON cohort. The admitted
 * frames carry the original ordered owner presentation and separately reduced semantic facts.
 * Byte identity binds the qualified equivalent render spelling, with no new dispatcher route.
 */
export function planAndroidV5MeasuredStepsBodyJson(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
): ReturnType<typeof planAndroidV5RichJsonSingleton> {
  return renderJsonSingleton(ports, frames, 'measured-steps-body-json');
}

async function renderJsonSingleton(
  ports: AndroidV5RichJsonSingletonPorts, frames: RichFrames, scope: 'rich-json' | 'measured-steps-body-json',
): ReturnType<typeof planAndroidV5RichJsonSingleton> {
  return finishJsonSingleton(ports, await prepareRichJson(ports, frames, scope));
}

/** Comparison of the exact live JSON-only snapshots held by the native writer. */
export async function planAndroidV5NativeBoundRichJson(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
): ReturnType<typeof planAndroidV5RichJsonSingleton> {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, androidV5RichJsonFrameSizes);
  return finishJsonSingleton(ports, await prepareRichJson(ports, frames, 'rich-json', owner, identity));
}

/** Comparison of the exact live CSV-only snapshots held by the native writer. */
export async function planAndroidV5NativeBoundRichCsv(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
): Promise<{ readonly plan: AndroidV5RichCsvPlan; readonly artifactBytes: readonly [Uint8Array] }> {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, androidV5RichCsvFrameSizes);
  const prepared = await prepareRichJson(ports, frames, 'rich-csv', owner, identity);
  const bytes = prepared.artifactBytes;
  let artifact: AndroidV5RichCsvPlan['items'][0];
  try {
    artifact = await identifyAndroidV5SparseStepsArtifact(
      prepared.identity, prepared.relativeStem + '.csv', 'text/csv; charset=utf-8', bytes, ports.sha256,
    );
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  }
  return {
    plan: { ...prepared.plan, items: [artifact], total_byte_count: bytes.length },
    artifactBytes: [bytes],
  };
}

async function finishJsonSingleton(
  ports: AndroidV5RichJsonSingletonPorts,
  prepared: Awaited<ReturnType<typeof prepareRichJson>>,
): ReturnType<typeof planAndroidV5RichJsonSingleton> {
  const artifactBytes = prepared.artifactBytes;
  let artifact: AndroidV5RichJsonSingletonPlan['items'][0];
  try {
    artifact = await identifyAndroidV5SparseStepsArtifact(
      prepared.identity, prepared.relativeStem + '.json', 'application/json', artifactBytes, ports.sha256,
    );
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  }
  return {
    plan: { ...prepared.plan, items: [artifact], total_byte_count: artifactBytes.length },
    artifactBytes,
  };
}

/** Private comparison of the independent rich JSON+CSV cohort. Both bodies remain in memory until both
 * identities exist. Only the ordered CSV rows captured by Kotlin and retained Rust are admitted here.
 */
export async function planAndroidV5RichJsonCsv(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
): Promise<{ readonly plan: AndroidV5RichJsonCsvPlan; readonly artifactBytes: readonly [Uint8Array, Uint8Array] }> {
  return renderRichJsonCsv(ports, await prepareRichJson(ports, frames, 'rich-json-csv'));
}

/** Native-bound live pair. The trusted native adapter supplies original custody hashes and actual IDs. */
export async function planAndroidV5BoundRichJsonCsv(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5BoundRichJsonCsvBinding,
): Promise<{ readonly plan: AndroidV5RichJsonCsvPlan; readonly artifactBytes: readonly [Uint8Array, Uint8Array] }> {
  return renderRichJsonCsv(ports, await prepareRichJson(ports, frames, 'rich-json-csv', snapshotNativeBinding(binding)));
}

/**
 * Private measured-size comparison. The trusted native owner supplies the binding
 * for its exact completed semantic and ordered presentation bytes. Digests verify
 * those snapshots in transit. This entry does not authenticate arbitrary callers.
 */
export async function planAndroidV5NativeSizedRichJsonCsv(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
): Promise<{ readonly plan: AndroidV5RichJsonCsvPlan; readonly artifactBytes: readonly [Uint8Array, Uint8Array] }> {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, androidV5RichJsonCsvFrameSizes);
  return renderRichJsonCsv(ports, await prepareRichJson(ports, frames, 'rich-json-csv', owner, identity));
}

function kotlinFrontmatterDay(day: JsonValue, allowPartial = false): JsonValue {
  // HealthDataFields.extract emits planned workouts and medical resources before
  // its workout summary. Change only the presentation order used by these two documents.
  const metrics = a(day, 'metrics');
  const countsBeforeWorkouts = ['planned_workout_count', 'medical_resource_count'];
  const ordered = metrics.filter(metric => !countsBeforeWorkouts.includes(t(metric, 'output_key')));
  const workoutIndex = ordered.findIndex(metric => t(metric, 'output_key') === 'workout_count');
  const counts = countsBeforeWorkouts.map(key => metrics.find(metric => t(metric, 'output_key') === key));
  if (!allowPartial && (workoutIndex < 0 || counts.some(metric => metric === undefined))) invalid();
  const before = counts.filter(metric => metric !== undefined);
  if (workoutIndex < 0 || before.length === 0) return day;
  ordered.splice(workoutIndex, 0, ...before);
  const frontmatterMetrics = ordered.map((metric, ordinal) => renderObject(fields(metric).map(entry =>
    entry.key === 'ordinal' ? { key: 'ordinal', value: { kind: 'number', lexeme: String(ordinal) } } : entry,
  )));
  return renderObject(fields(day).map(entry => entry.key === 'metrics'
    ? { key: 'metrics', value: renderArray(frontmatterMetrics) } : entry));
}

function renderKotlinMarkdown(
  config: JsonValue, day: JsonValue, format: 'markdown' | 'obsidian_bases', displayDate?: string,
): Uint8Array {
  const fragments = renderFragments(config, day, format, exactScalars);
  if (format === 'markdown' && !b(config, 'include_metadata')) return utf8(Array.from(fragments).join(''));
  if (fragments.next().value !== '---\n') invalid();
  let dateLine = '';
  const frontmatter = get(config, 'frontmatter');
  if (b(frontmatter, 'include_date') && displayDate !== undefined && displayDate !== t(day, 'owner_date')) {
    const key = t(frontmatter, 'date_key');
    if (fragments.next().value !== `${key}: ${t(day, 'owner_date')}\n`) invalid();
    dateLine = `${key}: ${displayDate}\n`;
  }
  return utf8('---\nhealthmd_schema_profile: android-analytical-v5\n' + dateLine + Array.from(fragments).join(''));
}

/** Private comparison of the sealed four-format native writer capture. */
export async function planAndroidV5RichKotlinFourFormats(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
) {
  return renderKotlinFourFormats(ports, await prepareRichJson(ports, frames, 'rich-kotlin-four-formats'));
}

/** Comparison entry for the trusted native writer's exact render and semantic snapshots. */
export async function planAndroidV5NativeBoundKotlinFourFormats(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
) {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, androidV5FourFormatFrameSizes);
  return renderKotlinFourFormats(ports, await prepareRichJson(ports, frames, 'rich-kotlin-four-formats', owner, identity));
}

export async function planAndroidV5NativeBoundKotlinMarkdownBases(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
) {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, androidV5MarkdownBasesFrameSizes);
  const prepared = await prepareRichDay(ports, frames, 'rich-kotlin-markdown-bases', owner, identity);
  expectFields(prepared.documents, { json_root: null });
  const { items, artifactBytes } = await renderKotlinMarkdownPair(ports, prepared);
  return {
    plan: { ...prepared.plan, items, total_byte_count: artifactBytes[0].length + artifactBytes[1].length },
    artifactBytes,
  };
}

export async function planAndroidV5NativeBoundRichSelection(
  ports: AndroidV5RichJsonSingletonPorts,
  frames: RichFrames,
  binding: AndroidV5NativeSizedRichJsonCsvBinding,
  selection: typeof androidV5MeasuredRichSelections[number],
) {
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, selection.shapes);
  const prepared = await prepareRichDay(ports, frames, 'rich-kotlin-markdown-bases', owner, identity,
    selection.formats, selection.units);
  return renderKotlinSelection(ports, prepared, selection.formats, selection.units);
}

export async function planAndroidV5BoundedRichSelection(
  ports: AndroidV5RichJsonSingletonPorts, frames: RichFrames, binding: AndroidV5NativeSizedRichJsonCsvBinding,
  formatMask: number, units: RichUnits, calendarTimeZone: string, presentation: AndroidV5Presentation,
) {
  if (!Number.isInteger(formatMask) || formatMask < 1 || formatMask > 15 ||
      frames.renderConfiguration.length > 4_096 || frames.renderBatch.length > 131_072 ||
      frames.semanticResult.length > 65_536) invalid();
  const formats = fourFormatOrder.filter((_, index) => (formatMask & (1 << index)) !== 0);
  const owner = snapshotNativeBinding(binding, 5);
  const identity = nativeSizedIdentities(bindingField(binding, 'frameByteLength'), owner, [{
    renderConfiguration: frames.renderConfiguration.length,
    renderBatch: frames.renderBatch.length,
    semanticResult: frames.semanticResult.length,
  }]);
  const prepared = await prepareRichDay(ports, frames, 'rich-kotlin-markdown-bases', owner, identity,
    formats, units, true, calendarTimeZone, presentation);
  return renderKotlinSelection(ports, prepared, formats, units, true);
}

async function renderKotlinSelection(
  ports: AndroidV5RichJsonSingletonPorts, prepared: Awaited<ReturnType<typeof prepareRichDay>>,
  formats: readonly RichFormat[], units: RichUnits, allowPartial = false,
) {
  if (!formats.includes('json')) expectFields(prepared.documents, { json_root: null });
  const rendersFrontmatter = formats.includes('obsidian_bases') ||
    (formats.includes('markdown') && b(prepared.configValue, 'include_metadata'));
  const day = rendersFrontmatter
    ? kotlinFrontmatterDay(prepared.renderDayValue, allowPartial) : prepared.renderDayValue;
  const items = [];
  const artifactBytes = [];
  let total = 0;
  for (const format of formats) {
    if (items.length > 0) await ports.yieldToHost();
    const [suffix, media, bytes] = (() => {
      switch (format) {
        case 'markdown': return ['.md', 'text/markdown; charset=utf-8',
          renderKotlinMarkdown(prepared.configValue, day, format, prepared.displayDate)] as const;
        case 'obsidian_bases': return [formats.includes('markdown') ? '-bases.md' : '.md',
          'text/markdown; charset=utf-8',
          renderKotlinMarkdown(prepared.configValue, day, format, prepared.displayDate)] as const;
        case 'json': return ['.json', 'application/json',
          renderJsonDocument(prepared.documents, prepared.displayDate, false, units)] as const;
        case 'csv': return ['.csv', 'text/csv; charset=utf-8',
          utf8(Array.from(renderFragments(prepared.configValue, prepared.renderDayValue, 'csv', exactScalars)).join(''))] as const;
      }
    })();
    if (bytes.length === 0 || bytes.length > 16_384) invalid();
    const path = prepared.relativeStem + suffix;
    validateRichPath(path);
    try {
      items.push(await identifyAndroidV5SparseStepsArtifact(prepared.identity, path, media, bytes, ports.sha256));
    } catch {
      throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
    }
    artifactBytes.push(bytes);
    total += bytes.length;
  }
  return { plan: { ...prepared.plan, items, total_byte_count: total }, artifactBytes };
}

async function renderKotlinMarkdownPair(
  ports: AndroidV5RichJsonSingletonPorts,
  prepared: Awaited<ReturnType<typeof prepareRichDay>>,
) {
  const day = kotlinFrontmatterDay(prepared.renderDayValue);
  const markdown = renderKotlinMarkdown(prepared.configValue, day, 'markdown');
  const bases = renderKotlinMarkdown(prepared.configValue, day, 'obsidian_bases');
  if (markdown.length > 16_384 || bases.length > 16_384) invalid();

  async function identify<MediaType extends string>(suffix: string, mediaType: MediaType, bytes: Uint8Array) {
    try {
      return await identifyAndroidV5SparseStepsArtifact(
        prepared.identity, prepared.relativeStem + suffix, mediaType, bytes, ports.sha256,
      );
    } catch {
      throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
    }
  }
  const markdownItem = await identify('.md', 'text/markdown; charset=utf-8', markdown);
  await ports.yieldToHost();
  const basesItem = await identify('-bases.md', 'text/markdown; charset=utf-8', bases);
  return { identify, items: [markdownItem, basesItem] as const, artifactBytes: [markdown, bases] as const };
}

async function renderKotlinFourFormats(
  ports: AndroidV5RichJsonSingletonPorts,
  prepared: Awaited<ReturnType<typeof prepareRichJson>>,
): Promise<{
  readonly plan: AndroidV5RichKotlinPlan;
  readonly artifactBytes: readonly [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
}> {
  const { configValue, renderDayValue } = prepared;
  const json = prepared.artifactBytes;
  const csv = utf8(Array.from(renderFragments(configValue, renderDayValue, 'csv', exactScalars)).join(''));
  if (csv.length > 16_384) invalid();
  const { identify, items, artifactBytes: markdownBytes } = await renderKotlinMarkdownPair(ports, prepared);
  const artifactBytes = [...markdownBytes, json, csv] as const;
  await ports.yieldToHost();
  const jsonItem = await identify('.json', 'application/json', json);
  await ports.yieldToHost();
  const csvItem = await identify('.csv', 'text/csv; charset=utf-8', csv);
  return {
    plan: {
      ...prepared.plan, items: [...items, jsonItem, csvItem],
      total_byte_count: artifactBytes.reduce((total, bytes) => total + bytes.length, 0),
    },
    artifactBytes,
  };
}

async function renderRichJsonCsv(
  ports: AndroidV5RichJsonSingletonPorts,
  prepared: Awaited<ReturnType<typeof prepareRichJson>>,
): Promise<{ readonly plan: AndroidV5RichJsonCsvPlan; readonly artifactBytes: readonly [Uint8Array, Uint8Array] }> {
  const json = prepared.artifactBytes;
  const csv = utf8(Array.from(renderFragments(prepared.configValue, prepared.renderDayValue, 'csv', exactScalars)).join(''));
  if (csv.length > 16_384) invalid();

  let jsonItem: AndroidV5RichJsonCsvPlan['items'][0];
  let csvItem: AndroidV5RichJsonCsvPlan['items'][1];
  try {
    jsonItem = await identifyAndroidV5SparseStepsArtifact(
      prepared.identity, prepared.relativeStem + '.json', 'application/json', json, ports.sha256,
    );
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  }
  // Observe cancellation between offers before opening any CSV handles.
  await ports.yieldToHost();
  try {
    csvItem = await identifyAndroidV5SparseStepsArtifact(
      prepared.identity, prepared.relativeStem + '.csv', 'text/csv; charset=utf-8', csv, ports.sha256,
    );
  } catch {
    throw new AndroidV5RichJsonSingletonFailure('hash_unavailable');
  }
  return {
    plan: { ...prepared.plan, items: [jsonItem, csvItem], total_byte_count: json.length + csv.length },
    artifactBytes: [json, csv],
  };
}
