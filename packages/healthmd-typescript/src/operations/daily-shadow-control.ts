import { MAX_ANDROID_V6_AGGREGATE_BATCH_BYTES, planAndroidV6AggregatePreview, type WakeDateV6SemanticBinding } from './android-v6-aggregate-preview-plan.js';
import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { createAndroidWakeDateV6SdkSemanticSession, SemanticFailure } from '../domain/android-frozen-sdk.js';
import { RenderFailure } from '../render/android-frozen-v4.js';
import { prepareAndroidFrozenNightNotePatch, type AndroidFrozenNightNoteInput } from '../render/android-frozen-scoped-note.js';
import { renderAndroidV6ExistingNote } from '../render/android-v6-existing-note.js';
import { createAndroidFrozenDailyShadowSession, createAndroidFrozenApiShadowSession, createAndroidFrozenDailyAppendShadowSession, createAndroidFrozenDailyDirectUpdateShadowSession, createAndroidFrozenWeightEntryShadowSession, ShadowHostFailure } from './android-frozen-daily-shadow.js';
import { AndroidV5SparseStepsJsonFailure, MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES,
  planAndroidV5SparseStepsJson } from './android-v5-sparse-steps-json-plan.js';
import { planAndroidV5SparseStepsJsonCsv } from './android-v5-sparse-steps-json-csv-plan.js';
import { AndroidV6WakeDatePreviewJsonFailure, MAX_ANDROID_V6_CONFIGURED_REQUEST_BYTES,
  planAndroidV6WakeDatePreviewFormats, planAndroidV6WakeDatePreviewJson }
  from './android-v6-wake-date-preview-json-plan.js';
import { DAILY_SHADOW_CHUNK_BYTES, DAILY_SHADOW_LIMITS, type AndroidDailyShadowPorts,
  type AndroidFrozenApiShadowSession, type AndroidFrozenAppendShadowSession, type AndroidFrozenDirectUpdateShadowSession,
  type ByteDescriptor, type Sha256Handle, type ShadowSha256Port, type SpoolHandle } from './android-frozen-daily-shadow.types.js';

export interface DailyShadowControl {
  execute(controlJSON: string, chunkBase64: string): Promise<string>;
  /** Only sets a flag; safe during an in-flight asynchronous exchange, without native callbacks. */
  cancel(): void;
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const maximumBase64 = 87_384;
const maximumSparseV5Base64 = Math.ceil(MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES / 3) * 4;
const maximumConfiguredV6Base64 = Math.ceil(MAX_ANDROID_V6_CONFIGURED_REQUEST_BYTES / 3) * 4;
class CallbackFailure extends Error {}
function fail(code: ConstructorParameters<typeof ShadowHostFailure>[0]): never { throw new ShadowHostFailure(code); }
function decimal(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value)) fail('host_sequence_invalid');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number > maximum) fail('host_sequence_invalid');
  return number;
}
export function encodeShadowChunk(bytes: Uint8Array): string {
  if (bytes.byteLength > DAILY_SHADOW_CHUNK_BYTES) fail('host_limit_exceeded');
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    result += alphabet[a >> 2]! + alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]! +
      (b === undefined ? '=' : alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!) +
      (c === undefined ? '=' : alphabet[c & 63]!);
  }
  return result;
}
export function decodeShadowChunk(value: string): Uint8Array {
  if (typeof value !== 'string') fail('host_sequence_invalid');
  if (value.length > maximumBase64) fail('host_limit_exceeded');
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail('host_sequence_invalid');
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const length = value.length / 4 * 3 - padding;
  if (length > DAILY_SHADOW_CHUNK_BYTES) fail('host_limit_exceeded');
  const result = new Uint8Array(length); let at = 0;
  for (let i = 0; i < value.length; i += 4) {
    const a = alphabet.indexOf(value[i]!), b = alphabet.indexOf(value[i + 1]!);
    const c = alphabet.indexOf(value[i + 2]!), d = alphabet.indexOf(value[i + 3]!);
    if (at < length) result[at++] = (a << 2) | (b >> 4);
    if (at < length) result[at++] = (b << 4) | (c >> 2);
    if (at < length) result[at++] = (c << 6) | d;
  }
  if (encodeShadowChunk(result) !== value) fail('host_sequence_invalid');
  return result;
}
const keys: Readonly<Record<string, readonly string[]>> = Object.freeze({
  planSparseV5: [], planSparseV5JsonCsv: [], planWakeDateV6Preview: [], planWakeDateV6SummaryFormats: [],
  planWakeDateV6ConfiguredFormats: [], stageWakeDateV6MarkdownTemplate: [], finishWakeDateV6Aggregate: [],
  renderWakeDateV6ExistingNote: [],
  open: ['operation'], beginInput: ['kind', 'ordinalDecimal', 'byteCountDecimal', 'sha256'],
  appendInput: ['upload', 'offsetDecimal'], commitInput: ['upload'], abortInput: ['upload'],
  semanticDescriptor: [], finishPlan: [], artifactDescriptor: ['index'],
  readSemanticResult: ['offsetDecimal', 'maximumBytes'], readArtifact: ['index', 'offsetDecimal', 'maximumBytes'],
  notePatchDescriptor: [], readNotePatch: ['offsetDecimal', 'maximumBytes'],
  cancelSession: [], disposeSession: [],
});
type Control = Readonly<Record<string, string | number>>;
type TypedPlanOperation = 'planSparseV5' | 'planSparseV5JsonCsv' | 'planWakeDateV6Preview' |
  'planWakeDateV6SummaryFormats' | 'planWakeDateV6ConfiguredFormats';
function isTypedPlan(operation: unknown): operation is TypedPlanOperation {
  return operation === 'planSparseV5' || operation === 'planSparseV5JsonCsv' ||
    operation === 'planWakeDateV6Preview' || operation === 'planWakeDateV6SummaryFormats' ||
    operation === 'planWakeDateV6ConfiguredFormats';
}
async function parseControl(text: string): Promise<Control> {
  if (typeof text !== 'string') fail('host_sequence_invalid');
  if (text.length > 1024) fail('host_limit_exceeded');
  const bytes = exactScalars.encodeUtf8(text);
  if (!bytes) fail('host_sequence_invalid');
  if (bytes.length > 1024) fail('host_limit_exceeded');
  const parsed = await losslessJson.parse(bytes, { maximumBytes: 1024, yieldToHost: async () => {} });
  if (!parsed.ok || parsed.value.kind !== 'object') fail('host_sequence_invalid');
  const fields = new Map<string, JsonValue>();
  for (const entry of parsed.value.entries) {
    if (fields.has(entry.key)) fail('host_sequence_invalid'); fields.set(entry.key, entry.value);
  }
  const version = fields.get('version'), operation = fields.get('op');
  if (version?.kind !== 'number' || version.lexeme !== '1' || operation?.kind !== 'string' || !Object.hasOwn(keys, operation.value)) fail('host_sequence_invalid');
  const allowed = ['version', 'op', ...keys[operation.value]!];
  if (fields.size !== allowed.length || [...fields.keys()].some(key => !allowed.includes(key))) fail('host_sequence_invalid');
  const result: Record<string, string | number> = Object.create(null);
  for (const [key, value] of fields) {
    if (key === 'index' || key === 'maximumBytes' || key === 'version') {
      if (value.kind !== 'number' || !/^(0|[1-9][0-9]*)$/.test(value.lexeme)) fail('host_sequence_invalid');
      const number = Number(value.lexeme);
      if (!Number.isSafeInteger(number) || number > 0xffff_ffff) fail('host_sequence_invalid');
      result[key] = number;
    } else {
      if (value.kind !== 'string') fail('host_sequence_invalid'); result[key] = value.value;
    }
  }
  return result;
}
const inputLimits = Object.freeze({
  semantic_configuration: DAILY_SHADOW_LIMITS.semanticConfigurationBytes,
  semantic_batch: DAILY_SHADOW_LIMITS.semanticBatchBytes,
  render_configuration: DAILY_SHADOW_LIMITS.renderConfigurationBytes,
  render_batch: DAILY_SHADOW_LIMITS.renderBatchBytes,
  scoped_note_input: 262_144,
});
type InputKind = keyof typeof inputLimits;
const aggregateInputLimits: Partial<Record<InputKind, number>> = {
  semantic_configuration: 4096,
  semantic_batch: 65_536,
  render_batch: MAX_ANDROID_V6_AGGREGATE_BATCH_BYTES,
};
interface Upload { readonly id: string; readonly kind: InputKind; readonly bytes: Uint8Array; readonly digest: string; readonly hash: Sha256Handle; accepted: number }

async function parseNoteInput(bytes: Uint8Array, yieldToHost: () => Promise<void>): Promise<AndroidFrozenNightNoteInput> {
  const parsed = await losslessJson.parse(bytes, { maximumBytes: inputLimits.scoped_note_input, yieldToHost });
  if (!parsed.ok || parsed.value.kind !== 'object' || parsed.value.entries.length !== 7) fail('host_sequence_invalid');
  const fields = new Map(parsed.value.entries.map(({ key, value }) => [key, value]));
  const profile = fields.get('profile'), timezone = fields.get('calendar_timezone');
  const record = fields.get('record_json'), bases = fields.get('bases'), markdown = fields.get('markdown');
  const selected = fields.get('selected_properties'), sections = fields.get('inject_sections');
  if (profile?.kind !== 'string' || timezone?.kind !== 'string' || record?.kind !== 'string' ||
      bases?.kind !== 'string' || markdown?.kind !== 'string' || selected?.kind !== 'array' ||
      sections?.kind !== 'boolean') fail('host_sequence_invalid');
  if (profile.value !== 'android_frozen_v4' || timezone.value !== 'UTC') fail('host_scope_unsupported');
  const selectedProperties = selected.items.map(item => {
    if (item.kind !== 'string') fail('host_sequence_invalid');
    return item.value;
  });
  return {
    profile: 'android-frozen-v4', calendarTimezone: 'UTC', recordJson: record.value, bases: bases.value,
    markdown: markdown.value, selectedProperties, injectSections: sections.value,
  };
}

/** Closed framing only; domain, native storage and I/O authority stay in their existing owners. */
export function createDailyShadowControl(ports: AndroidDailyShadowPorts): DailyShadowControl {
  let session: AndroidFrozenApiShadowSession | AndroidFrozenAppendShadowSession | AndroidFrozenDirectUpdateShadowSession | undefined;
  let phase: 'new' | 'open' | 'semantic' | 'render' | 'finished' = 'new';
  let semanticCompleted = false, semanticNext = 0, renderNext = 0;
  let upload: Upload | undefined;
  let noteMode = false;
  let noteStorage: SpoolHandle | undefined, noteDescriptor: ByteDescriptor | undefined;
  let wakeDateTemplate: Uint8Array | undefined;
  let wakeDateAggregate = false;
  let wakeDateSemantic = false;
  let wakeDateCandidate = false;
  let aggregateSemanticConfiguration: Uint8Array | undefined;
  let aggregateSemanticBinding: WakeDateV6SemanticBinding | undefined;
  let candidateSemantic: Uint8Array | undefined;
  let candidateReadOffset = 0;
  let aggregateConfiguration: Uint8Array | undefined;
  let aggregateBatch: Uint8Array | undefined;
  let wakeDateArtifacts: readonly Uint8Array[] | undefined;
  let busy = false, disposed = false, cancelled = false;
  const hashes = new Set<Sha256Handle>();
  async function callback<T>(action: () => Promise<T>): Promise<T> {
    try { return await action(); } catch { throw new CallbackFailure(); }
  }
  async function createHash(): Promise<Sha256Handle> {
    const handle = await callback(() => ports.sha256.create());
    if (typeof handle !== 'string' || handle.length === 0 || handle.length > 256 || !exactScalars.encodeUtf8(handle)) throw new CallbackFailure();
    hashes.add(handle); return handle;
  }
  async function finishHash(handle: Sha256Handle): Promise<string> {
    const digest = await callback(() => ports.sha256.finish(handle));
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) throw new CallbackFailure();
    hashes.delete(handle); return digest;
  }
  async function releaseUpload(): Promise<void> {
    const current = upload; upload = undefined;
    if (current && hashes.has(current.hash)) {
      await callback(() => ports.sha256.discard(current.hash)); hashes.delete(current.hash);
    }
  }
  function clearCandidateSemantic(): void {
    candidateSemantic?.fill(0);
    candidateSemantic = undefined;
    candidateReadOffset = 0;
  }
  async function cleanup(): Promise<boolean> {
    disposed = true; upload = undefined; wakeDateTemplate = undefined; wakeDateArtifacts = undefined;
    aggregateConfiguration = undefined; aggregateBatch = undefined;
    aggregateSemanticConfiguration = undefined; aggregateSemanticBinding = undefined;
    clearCandidateSemantic();
    let released = true;
    if (session) { try { await session.dispose(); session = undefined; } catch { released = false; } }
    if (noteStorage !== undefined) {
      try { await callback(() => ports.spool.drop(noteStorage!)); noteStorage = undefined; } catch { released = false; }
    }
    noteDescriptor = undefined;
    for (const handle of hashes) {
      try { await callback(() => ports.sha256.discard(handle)); hashes.delete(handle); } catch { released = false; }
    }
    return released;
  }
  function checkNoteCancellation(): void {
    if (cancelled) fail('host_cancelled');
  }
  async function yieldNote(): Promise<void> {
    checkNoteCancellation();
    await callback(() => ports.yieldToHost());
    checkNoteCancellation();
  }
  async function prepareNote(bytes: Uint8Array): Promise<void> {
    try {
      checkNoteCancellation();
      const input = await parseNoteInput(bytes, yieldNote);
      const patch = exactScalars.encodeUtf8(await prepareAndroidFrozenNightNotePatch(input, yieldNote));
      checkNoteCancellation();
      if (!patch || patch.length === 0 || patch.length > DAILY_SHADOW_LIMITS.artifactBytes) fail('host_output_invalid');
      const storage = await callback(() => ports.spool.begin('artifact', String(patch.length)));
      noteStorage = storage;
      const hash = await createHash();
      for (let offset = 0; offset < patch.length; offset += DAILY_SHADOW_CHUNK_BYTES) {
        checkNoteCancellation();
        const chunk = patch.subarray(offset, offset + DAILY_SHADOW_CHUNK_BYTES);
        await callback(() => ports.spool.append(storage, String(offset), chunk));
        await callback(() => ports.sha256.update(hash, chunk));
      }
      const descriptor = { byteCountDecimal: String(patch.length), sha256: await finishHash(hash) };
      await callback(() => ports.spool.seal(storage, descriptor));
      checkNoteCancellation();
      noteDescriptor = descriptor;
      phase = 'finished';
    } catch (error) {
      if (cancelled) await cleanup();
      throw error;
    }
  }
  function success(result: unknown, operation: string | number): string {
    const text = JSON.stringify({ ok: true, result });
    // A 4096-byte path consisting of quotes expands when framed as JSON. The private
    // descriptor cap allows that complete public path rather than narrowing its grammar.
    const maximum = operation === 'artifactDescriptor' ? 9216
      : operation === 'planWakeDateV6ConfiguredFormats' ? 98304
      : operation === 'planWakeDateV6SummaryFormats' ? 12288
      : operation === 'planWakeDateV6Preview' ? 3072
      : operation === 'finishPlan' || isTypedPlan(operation) ? 2048 : 98304;
    if (text.length > maximum || (exactScalars.encodeUtf8(text)?.length ?? maximum + 1) > maximum) {
      fail('host_output_invalid');
    }
    return text;
  }
  function envelope(error: unknown): string {
    if (error instanceof SemanticFailure || error instanceof RenderFailure || error instanceof ShadowHostFailure) {
      const stage = error.code.startsWith('host_') ? 'host' : error instanceof SemanticFailure ? 'semantic' : 'render';
      return JSON.stringify({ ok: false, error: { stage, code: error.code, message: error.message } });
    }
    return JSON.stringify({ ok: false, error: { stage: 'host', code: 'host_unavailable', message: 'shadow host is unavailable' } });
  }
  function expectedOrdinal(kind: InputKind): number {
    if (wakeDateAggregate) {
      if (wakeDateSemantic) {
        if (kind === 'semantic_configuration' && phase === 'open') return 0;
        if (kind === 'semantic_batch' && phase === 'semantic' && aggregateSemanticConfiguration) return 0;
        if (kind === 'render_configuration' && phase === 'semantic' && aggregateSemanticBinding &&
            (!wakeDateCandidate || candidateReadOffset === candidateSemantic?.length)) return 0;
      } else if (kind === 'render_configuration' && phase === 'open') return 0;
      if (kind === 'render_batch' && phase === 'render' && aggregateBatch === undefined) return 0;
      fail('host_sequence_invalid');
    }
    if (noteMode) {
      if (kind === 'scoped_note_input' && phase === 'open') return 0;
      fail('host_sequence_invalid');
    }
    if (kind === 'semantic_configuration' && phase === 'open') return 0;
    if (kind === 'semantic_batch' && phase === 'semantic') return semanticNext;
    if (kind === 'render_configuration' && phase === 'semantic' && semanticCompleted) return 0;
    if (kind === 'render_batch' && phase === 'render') return renderNext;
    fail('host_sequence_invalid');
  }
  async function planTypedPreview(chunkBase64: string, operation: TypedPlanOperation) {
    if (phase !== 'new') fail('host_sequence_invalid');
    // This control opens no reusable session. A dispatched request consumes the instance.
    phase = 'finished';
    const template = wakeDateTemplate;
    wakeDateTemplate = undefined;
    try {
      checkPreviewCancellation();
      const configured = operation === 'planWakeDateV6ConfiguredFormats';
      if (template !== undefined && !configured) fail('host_sequence_invalid');
      if (chunkBase64.length > (configured ? maximumConfiguredV6Base64 : maximumSparseV5Base64)) fail('host_limit_exceeded');
      const request = decodeShadowChunk(chunkBase64);
      const sha256 = previewSha256;
      if (operation === 'planSparseV5JsonCsv') {
        const { plan, artifactBytes: [json, csv] } = await planAndroidV5SparseStepsJsonCsv(request, sha256);
        return { plan, chunksBase64: [encodeShadowChunk(json), encodeShadowChunk(csv)] };
      }
      if (configured || operation === 'planWakeDateV6SummaryFormats') {
        const { plan, artifactBytes } = await planAndroidV6WakeDatePreviewFormats(request, sha256, configured, template);
        if (template !== undefined) {
          wakeDateArtifacts = artifactBytes;
          return { plan };
        }
        return { plan, chunksBase64: artifactBytes.map(encodeShadowChunk) };
      }
      const { plan, artifactBytes } = operation === 'planWakeDateV6Preview'
        ? await planAndroidV6WakeDatePreviewJson(request, sha256)
        : await planAndroidV5SparseStepsJson(request, sha256);
      return { plan, chunkBase64: encodeShadowChunk(artifactBytes) };
    } catch (error) {
      return previewFailure(error);
    }
  }
  function checkPreviewCancellation(): void {
    if (cancelled) fail('host_cancelled');
  }
  const previewSha256: ShadowSha256Port = {
    async create() { checkPreviewCancellation(); return createHash(); },
    async update(handle, bytes) {
      checkPreviewCancellation();
      await callback(() => ports.sha256.update(handle, bytes));
    },
    async finish(handle) { checkPreviewCancellation(); return finishHash(handle); },
    async discard(handle) {
      await callback(() => ports.sha256.discard(handle));
      hashes.delete(handle);
    },
  };
  async function previewFailure(error: unknown): Promise<never> {
    if (cancelled) { await cleanup(); fail('host_cancelled'); }
    if (!(error instanceof AndroidV5SparseStepsJsonFailure) && !(error instanceof AndroidV6WakeDatePreviewJsonFailure)) throw error;
    if (error.code === 'invalid_request') fail('host_sequence_invalid');
    if (error.code === 'request_too_large') fail('host_limit_exceeded');
    fail('host_unavailable');
  }
  async function yieldPreview(): Promise<void> {
    checkPreviewCancellation();
    await callback(() => ports.yieldToHost());
    checkPreviewCancellation();
  }
  async function finishWakeDateV6SemanticBatch(batch: Uint8Array): Promise<ByteDescriptor> {
    const configuration = aggregateSemanticConfiguration ?? fail('host_sequence_invalid');
    aggregateSemanticConfiguration = undefined;
    try {
      const session = await createAndroidWakeDateV6SdkSemanticSession(configuration,
        { json: losslessJson, scalars: exactScalars, yieldToHost: yieldPreview });
      const result = await session.processBatch(batch, { isCancelled: () => cancelled });
      checkPreviewCancellation();
      const field = (object: JsonValue | undefined, key: string) =>
        object?.kind === 'object' ? object.entries.find(entry => entry.key === key)?.value : undefined;
      const sessionId = field(result, 'session_id');
      const state = field(result, 'state');
      const days = field(result, 'days');
      const day = days?.kind === 'array' && days.items.length === 1 ? days.items[0] : undefined;
      const owner = field(day, 'owner_date');
      const values = field(day, 'values');
      const calendar = field(field(result, 'sleep_capture_context'), 'calendar_timezone');
      if (state?.kind !== 'string' || state.value !== 'completed' ||
          sessionId?.kind !== 'string' || owner?.kind !== 'string' || calendar?.kind !== 'string' || values?.kind !== 'array') fail('host_output_invalid');
      const hash = await previewSha256.create();
      let length = 0;
      const candidateBytes = wakeDateCandidate ? new Uint8Array(65_536) : undefined;
      try {
        await losslessJson.writeCanonical(result, {
          async write(chunk) {
            const offset = length;
            length += chunk.length;
            if (length > 65_536) fail('host_limit_exceeded');
            candidateBytes?.set(chunk, offset);
            await previewSha256.update(hash, chunk);
          },
        }, yieldPreview);
        const sha256 = await previewSha256.finish(hash);
        checkPreviewCancellation();
        aggregateSemanticBinding = {
          sessionId: sessionId.value, ownerDate: owner.value, calendarTimezone: calendar.value, values: values.items,
        };
        candidateSemantic = candidateBytes?.subarray(0, length);
        return { byteCountDecimal: String(length), sha256 };
      } finally {
        if (!candidateSemantic) candidateBytes?.fill(0);
        if (hashes.has(hash)) await previewSha256.discard(hash);
      }
    } catch (error) {
      if (cancelled) { await cleanup(); fail('host_cancelled'); }
      throw error;
    }
  }
  async function finishWakeDateV6Aggregate() {
    if (phase !== 'render' || !aggregateConfiguration || !aggregateBatch) fail('host_sequence_invalid');
    const configuration = aggregateConfiguration, batch = aggregateBatch;
    const binding = aggregateSemanticBinding;
    aggregateConfiguration = undefined; aggregateBatch = undefined; aggregateSemanticBinding = undefined;
    phase = 'finished';
    try {
      checkPreviewCancellation();
      const { plan, artifactBytes } = await planAndroidV6AggregatePreview(configuration, batch, previewSha256, yieldPreview, binding);
      checkPreviewCancellation();
      wakeDateArtifacts = artifactBytes;
      return { plan };
    } catch (error) {
      return previewFailure(error);
    }
  }
  async function dispatch(control: Control, chunkBase64: string): Promise<unknown> {
    const op = control.op;
    if (op === 'disposeSession') {
      if (!await cleanup()) fail('host_unavailable'); return null;
    }
    if (disposed) fail('host_disposed');
    if (op === 'stageWakeDateV6MarkdownTemplate') {
      if (cancelled) fail('host_cancelled');
      if (phase !== 'new' || wakeDateTemplate !== undefined) fail('host_sequence_invalid');
      wakeDateTemplate = decodeShadowChunk(chunkBase64);
      return null;
    }
    if (op === 'renderWakeDateV6ExistingNote') {
      checkPreviewCancellation();
      if (phase !== 'new' || wakeDateTemplate !== undefined) fail('host_sequence_invalid');
      const request = decodeShadowChunk(chunkBase64);
      phase = 'finished';
      let note: Uint8Array;
      try { note = renderAndroidV6ExistingNote(request); }
      catch { fail('host_scope_unsupported'); }
      try {
        const hash = await previewSha256.create();
        await previewSha256.update(hash, note);
        return { byteCountDecimal: String(note.length), sha256: await previewSha256.finish(hash) };
      } catch (error) {
        return previewFailure(error);
      }
    }
    if (isTypedPlan(op)) return planTypedPreview(chunkBase64, op);
    if (op === 'readArtifact' && wakeDateArtifacts) {
      if (cancelled) { await cleanup(); fail('host_cancelled'); }
      const bytes = wakeDateArtifacts[control.index as number];
      const maximum = control.maximumBytes as number;
      if (!bytes || maximum < 1 || maximum > DAILY_SHADOW_CHUNK_BYTES) fail('host_sequence_invalid');
      const offset = decimal(control.offsetDecimal, bytes.length);
      return { offsetDecimal: control.offsetDecimal, chunkBase64: encodeShadowChunk(bytes.subarray(offset, offset + maximum)) };
    }
    if (op === 'open') {
      const create = control.operation === 'android_frozen_v4_daily_overwrite_shadow' ? createAndroidFrozenDailyShadowSession
        : control.operation === 'android_frozen_v4_daily_append_shadow' ? createAndroidFrozenDailyAppendShadowSession
        : control.operation === 'android_frozen_v4_daily_direct_update_shadow' ? createAndroidFrozenDailyDirectUpdateShadowSession
        : control.operation === 'android_frozen_v4_weight_entry_overwrite_shadow' ? createAndroidFrozenWeightEntryShadowSession
        : control.operation === 'android_frozen_v4_api_v1_shadow' ? createAndroidFrozenApiShadowSession : undefined;
      const openNote = control.operation === 'android_frozen_v4_scoped_night_note_shadow';
      const openCandidate = control.operation === 'android_v6_aggregate_preview_candidate';
      const openSemantic = openCandidate || control.operation === 'android_v6_aggregate_semantic_preview_shadow';
      const openAggregate = openSemantic || control.operation === 'android_v6_aggregate_preview_shadow';
      if (phase !== 'new' || wakeDateTemplate !== undefined || (!create && !openNote && !openAggregate)) fail('host_sequence_invalid');
      noteMode = openNote;
      wakeDateAggregate = openAggregate;
      wakeDateSemantic = openSemantic;
      wakeDateCandidate = openCandidate;
      session = create?.(ports); if (cancelled) session?.cancel(); phase = 'open';
      return { interfaceVersion: 1 };
    }
    if (op === 'cancelSession') { cancelled = true; clearCandidateSemantic(); session?.cancel(); return null; }
    if (wakeDateAggregate && cancelled) { await cleanup(); fail('host_cancelled'); }
    if (!session && !noteMode && !wakeDateAggregate) fail('host_sequence_invalid');
    if (op === 'beginInput') {
      if (upload || !Object.hasOwn(inputLimits, control.kind as string)) fail('host_sequence_invalid');
      const kind = control.kind as InputKind;
      if (decimal(control.ordinalDecimal, 0xffff_ffff) !== expectedOrdinal(kind)) fail('host_sequence_invalid');
      if (noteMode) checkNoteCancellation();
      const size = decimal(control.byteCountDecimal);
      if (size > (wakeDateAggregate ? aggregateInputLimits[kind] ?? inputLimits[kind] : inputLimits[kind])) fail('host_limit_exceeded');
      if (wakeDateAggregate && size === 0) fail('host_sequence_invalid');
      if (typeof control.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(control.sha256)) fail('host_sequence_invalid');
      const nonce = await createHash();
      const identity = exactScalars.encodeUtf8('healthmd.shadow_upload.v1\0' + nonce)!;
      await callback(() => ports.sha256.update(nonce, identity));
      const id = await finishHash(nonce);
      const hash = await createHash();
      upload = { id, kind, bytes: new Uint8Array(size), digest: control.sha256, hash, accepted: 0 };
      return { upload: id, acceptedOffsetDecimal: '0' };
    }
    if (op === 'appendInput' || op === 'commitInput' || op === 'abortInput') {
      const current = upload;
      if (!current || control.upload !== current.id) fail('host_sequence_invalid');
      if (op === 'abortInput') { await releaseUpload(); return null; }
      if (op === 'appendInput') {
        const offset = decimal(control.offsetDecimal);
        if (offset !== current.accepted) fail('host_sequence_invalid');
        const bytes = decodeShadowChunk(chunkBase64);
        if (offset + bytes.length > current.bytes.length) fail('host_limit_exceeded');
        await callback(() => ports.sha256.update(current.hash, bytes));
        current.bytes.set(bytes, offset); current.accepted += bytes.length;
        return { acceptedOffsetDecimal: String(current.accepted) };
      }
      if (current.accepted !== current.bytes.length) fail('host_sequence_invalid');
      const digest = await finishHash(current.hash); upload = undefined;
      if (digest !== current.digest) fail('host_digest_mismatch');
      if (current.kind === 'scoped_note_input') {
        await prepareNote(current.bytes); return null;
      }
      if (wakeDateAggregate) {
        if (current.kind === 'semantic_configuration') {
          aggregateSemanticConfiguration = current.bytes; phase = 'semantic'; return null;
        }
        if (current.kind === 'semantic_batch') return finishWakeDateV6SemanticBatch(current.bytes);
        if (current.kind === 'render_configuration') {
          aggregateConfiguration = current.bytes; phase = 'render';
          clearCandidateSemantic();
        } else {
          aggregateBatch = current.bytes;
        }
        return null;
      }
      if (!session) fail('host_sequence_invalid');
      if (current.kind === 'semantic_configuration') {
        await session.acceptSemanticConfiguration(current.bytes); phase = 'semantic'; return null;
      }
      if (current.kind === 'semantic_batch') {
        const result = await session.processSemanticBatch(current.bytes);
        semanticNext = result.nextBatchIndex; semanticCompleted = result.state === 'completed'; return result;
      }
      if (current.kind === 'render_configuration') {
        await session.acceptRenderConfiguration(current.bytes); phase = 'render'; return null;
      }
      const result = await session.processRenderBatch(current.bytes); renderNext = result.nextBatchIndex; return result;
    }
    if (upload) fail('host_sequence_invalid');
    if (wakeDateAggregate) {
      if (op === 'readSemanticResult' && wakeDateCandidate && phase === 'semantic' && candidateSemantic) {
        const maximum = control.maximumBytes as number;
        const offset = decimal(control.offsetDecimal, candidateSemantic.length);
        if (maximum < 1 || maximum > DAILY_SHADOW_CHUNK_BYTES || offset !== candidateReadOffset ||
            offset === candidateSemantic.length) fail('host_sequence_invalid');
        const chunk = candidateSemantic.subarray(offset, offset + maximum);
        candidateReadOffset += chunk.length;
        return { offsetDecimal: control.offsetDecimal, chunkBase64: encodeShadowChunk(chunk) };
      }
      if (op !== 'finishWakeDateV6Aggregate') fail('host_sequence_invalid');
      return finishWakeDateV6Aggregate();
    }
    if (noteMode) {
      if (!noteDescriptor || noteStorage === undefined) fail('host_sequence_invalid');
      if (op === 'notePatchDescriptor') return noteDescriptor;
      if (op !== 'readNotePatch') fail('host_sequence_invalid');
      const storage = noteStorage;
      const length = decimal(noteDescriptor.byteCountDecimal);
      const offset = decimal(control.offsetDecimal, length), maximum = control.maximumBytes as number;
      if (maximum < 1 || maximum > DAILY_SHADOW_CHUNK_BYTES) fail('host_sequence_invalid');
      const bytes = await callback(() => ports.spool.read(storage, String(offset), maximum));
      if (!(bytes instanceof Uint8Array) || bytes.length !== Math.min(maximum, length - offset)) fail('host_output_invalid');
      return { offsetDecimal: control.offsetDecimal, chunkBase64: encodeShadowChunk(bytes) };
    }
    if (!session) fail('host_sequence_invalid');
    if (op === 'semanticDescriptor') return session.semanticResultDescriptor();
    if (op === 'finishPlan') { const result = await session.finish(); phase = 'finished'; return result; }
    if (op === 'artifactDescriptor') return session.artifactDescriptor(control.index as number);
    if (op === 'readSemanticResult' || op === 'readArtifact') {
      const maximum = control.maximumBytes as number;
      if (maximum < 1 || maximum > DAILY_SHADOW_CHUNK_BYTES) fail('host_sequence_invalid');
      decimal(control.offsetDecimal);
      const bytes = op === 'readSemanticResult'
        ? await session.readSemanticResult(control.offsetDecimal as string, maximum)
        : await session.readArtifact(control.index as number, control.offsetDecimal as string, maximum);
      return { offsetDecimal: control.offsetDecimal, chunkBase64: encodeShadowChunk(bytes) };
    }
    fail('host_sequence_invalid');
  }
  return {
    async execute(controlJSON, chunkBase64) {
      let acquired = false;
      try {
        const control = await parseControl(controlJSON);
        if (typeof chunkBase64 !== 'string') fail('host_sequence_invalid');
        if (chunkBase64.length > maximumBase64) fail('host_limit_exceeded');
        if (control.op !== 'appendInput' && control.op !== 'stageWakeDateV6MarkdownTemplate' &&
            control.op !== 'renderWakeDateV6ExistingNote' &&
            !isTypedPlan(control.op) && chunkBase64 !== '') fail('host_sequence_invalid');
        if (busy) fail('host_busy');
        busy = true; acquired = true;
        const result = await dispatch(control, chunkBase64);
        if ((isTypedPlan(control.op) || control.op === 'renderWakeDateV6ExistingNote' ||
            (wakeDateCandidate && control.op === 'readSemanticResult')) && cancelled) {
          await cleanup(); fail('host_cancelled');
        }
        return success(result, control.op!);
      } catch (error) {
        if (!(error instanceof SemanticFailure || error instanceof RenderFailure || error instanceof ShadowHostFailure) ||
            error instanceof ShadowHostFailure && ['host_unavailable', 'host_output_invalid'].includes(error.code)) {
          await cleanup();
        }
        return envelope(error);
      } finally { if (acquired) busy = false; }
    },
    cancel() { if (!disposed) { cancelled = true; clearCandidateSemantic(); session?.cancel(); } },
  };
}
