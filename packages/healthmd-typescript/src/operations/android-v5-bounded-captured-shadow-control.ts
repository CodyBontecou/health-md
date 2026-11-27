import { SemanticFailure } from '../domain/android-frozen-sdk.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { shadowDomainPolicy } from '../generated/shadow-domain-policy.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import {
  decodeBoundedV5ComparisonFrame, decodeV5ComparisonFrame, encodeV5ComparisonFrame,
} from './android-v5-native-bound-shadow-control.js';
import {
  AndroidV5RichJsonSingletonFailure, defaultAndroidV5Presentation, planAndroidV5BoundedRichSelection,
  type AndroidV5NativeSizedRichJsonCsvBinding, type AndroidV5RichJsonSingletonPorts, type RichUnits,
} from './android-v5-rich-json-singleton-plan.js';
import {
  computeAndroidV5PreviewSemanticResult, computeAndroidV5SemanticResultWithLength,
} from './android-v5-rich-semantic-result.js';

const chunkSize = 65_536;
const calendarTimeZones = new Set(shadowDomainPolicy.accepted_time_zone_labels);
const descriptorFields = ['units', 'formatMask', 'render', 'semanticConfiguration', 'semanticBatch'];
const zonedDescriptorFields = [...descriptorFields, 'calendarTimeZone'];
const presentationDescriptorFields = [...zonedDescriptorFields, 'presentation'];
const command = (op: string, index?: number) => JSON.stringify({ version: 1, op, index });
export const beginV5BoundedCapture = command('acceptBoundV5SizedPart', 0);
export const beginV5PreviewCapture = command('acceptV5PreviewSemanticPart', 0);
const dispose = command('disposeSession');
const finish = command('planBoundV5Sized');
const producePreview = command('produceV5PreviewSemantic');
const success = (result: unknown) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });
const invalid = () => failure('render', 'invalid_request');
type SourceFrame = { byteLength: number; sha256: string };

function record(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function validWidth(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maximum;
}

function sourceFrame(value: unknown, maximum: number): value is SourceFrame {
  return record(value, ['byteLength', 'sha256']) && validWidth(value.byteLength, maximum) &&
    typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256);
}

function bindingFrom(frame: Uint8Array) {
  const text = decodeUtf8(frame);
  if (text === undefined) return undefined;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (JSON.stringify(value) !== text ||
      (!record(value, descriptorFields) && !record(value, zonedDescriptorFields) &&
        !record(value, presentationDescriptorFields)) ||
      (value.units !== 'metric' && value.units !== 'imperial') || !validWidth(value.formatMask, 15) ||
      !sourceFrame(value.semanticConfiguration, 4_096) || !sourceFrame(value.semanticBatch, 2 * chunkSize) ||
      !record(value.render, ['requestId', 'sessionId', 'ownerDate', 'frameSha256', 'frameByteLength'])) return undefined;
  const widths = value.render.frameByteLength;
  if (!record(widths, ['renderConfiguration', 'renderBatch', 'semanticResult']) ||
      !validWidth(widths.renderConfiguration, 4_096) || !validWidth(widths.renderBatch, 2 * chunkSize) ||
      !validWidth(widths.semanticResult, chunkSize)) return undefined;
  const zone = Object.hasOwn(value, 'calendarTimeZone') ? value.calendarTimeZone : 'UTC';
  if (typeof zone !== 'string' || !calendarTimeZones.has(zone)) return undefined;
  const presentation = Object.hasOwn(value, 'presentation') ? value.presentation : defaultAndroidV5Presentation;
  const presentationFields = ['includeMetadata', 'groupByCategory'];
  if ((!record(presentation, presentationFields) && !record(presentation, [...presentationFields, 'displayDate'])) ||
      typeof presentation.includeMetadata !== 'boolean' || typeof presentation.groupByCategory !== 'boolean') return undefined;
  const displayDate = Object.hasOwn(presentation, 'displayDate') ? presentation.displayDate : undefined;
  if (displayDate !== undefined &&
      (typeof displayDate !== 'string' || displayDate.length < 1 || /[\r\n\0]/u.test(displayDate) ||
        (encodeUtf8(displayDate)?.length ?? Infinity) > 64)) return undefined;
  return {
    units: value.units as RichUnits, mask: value.formatMask, zone,
    presentation: { includeMetadata: presentation.includeMetadata, groupByCategory: presentation.groupByCategory, displayDate },
    render: value.render as unknown as AndroidV5NativeSizedRichJsonCsvBinding,
    semanticConfiguration: value.semanticConfiguration, semanticBatch: value.semanticBatch,
  };
}

function parts(size: number): number[] {
  return size <= chunkSize ? [size] : [chunkSize, size - chunkSize];
}

function semanticConfigurationForReducer(configuration: Uint8Array, zone: string): Uint8Array {
  if (zone === 'UTC') return configuration;
  const text = decodeUtf8(configuration);
  const capturedField = `"calendar_time_zone":"${zone}"`;
  const fieldOffset = text?.indexOf(capturedField) ?? -1;
  if (text === undefined || fieldOffset < 0 || text.lastIndexOf(capturedField) !== fieldOffset) {
    throw new SemanticFailure('host_scope_unsupported');
  }
  // Android supplies the owner dates in the records. After the captured zone
  // has been checked, the existing v5 reducer can validate the UTC projection
  // without changing any other field or recalculating the dates.
  const projected = encodeUtf8(text.replace(capturedField, '"calendar_time_zone":"UTC"'));
  if (!projected) throw new SemanticFailure('invalid_semantic_config');
  return projected;
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const first = chunks[0]!;
  const last = chunks[1]!;
  const value = new Uint8Array(first.length + last.length);
  value.set(first);
  value.set(last, first.length);
  return value;
}

export async function matchesV5CaptureDigest(
  ports: AndroidV5RichJsonSingletonPorts, frames: readonly Uint8Array[], expected: string,
) {
  return await captureDigest(ports, frames) === expected;
}

async function captureDigest(ports: AndroidV5RichJsonSingletonPorts, frames: readonly Uint8Array[]) {
  const handle = await ports.sha256.create();
  let finished = false;
  try {
    for (const frame of frames) await ports.sha256.update(handle, frame);
    const digest = await ports.sha256.finish(handle);
    finished = true;
    return digest;
  } finally {
    if (!finished) await ports.sha256.discard(handle);
  }
}

export function createV5PreviewSemanticControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  let state: 'receiving' | 'reducing' | 'sealed' | 'disposed' = 'receiving';
  let descriptor: { zone: string; configuration: SourceFrame; batch: SourceFrame } | undefined;
  const chunks: Uint8Array[] = [];
  let cancelled = false;

  return {
    async execute(control, body) {
      if (control === dispose && body === '' && state !== 'reducing' && state !== 'disposed') {
        state = 'disposed';
        descriptor = undefined;
        chunks.length = 0;
        return success(null);
      }
      if (state !== 'receiving') return invalid();
      if (!descriptor) {
        if (control !== beginV5PreviewCapture) return invalid();
        const frame = decodeBoundedV5ComparisonFrame(body, 512);
        const text = frame && decodeUtf8(frame);
        if (text === undefined) return invalid();
        let value: unknown;
        try { value = JSON.parse(text); } catch { return invalid(); }
        if (JSON.stringify(value) !== text || !record(value, ['zone', 'configuration', 'batch']) ||
            typeof value.zone !== 'string' || !calendarTimeZones.has(value.zone) ||
            !sourceFrame(value.configuration, 4_096) || !sourceFrame(value.batch, 2 * chunkSize)) return invalid();
        descriptor = { zone: value.zone, configuration: value.configuration, batch: value.batch };
        return success({ nextPart: 1 });
      }
      const lengths = [descriptor.configuration.byteLength, ...parts(descriptor.batch.byteLength)];
      const index = chunks.length;
      if (index < lengths.length && control === command('acceptV5PreviewSemanticPart', index + 1)) {
        const frame = decodeV5ComparisonFrame(body, [lengths[index]!]);
        if (!frame) return invalid();
        chunks.push(frame);
        return success({ nextPart: index + 2 });
      }
      if (index !== lengths.length || control !== producePreview || body !== '') return invalid();
      state = 'reducing';
      try {
        const source = chunks[0]!;
        const raw = chunks.slice(1);
        if (!await matchesV5CaptureDigest(ports, [source], descriptor.configuration.sha256) ||
            !await matchesV5CaptureDigest(ports, raw, descriptor.batch.sha256)) return invalid();
        const result = await computeAndroidV5PreviewSemanticResult(
          semanticConfigurationForReducer(source, descriptor.zone), joined(raw),
          { isCancelled: () => cancelled }, ports.yieldToHost,
        );
        if (!result || cancelled) return failure('host', 'host_cancelled');
        const sha256 = await captureDigest(ports, [result]);
        if (cancelled) return failure('host', 'host_cancelled');
        return success({ byteLength: result.byteLength, sha256, contentBase64: encodeV5ComparisonFrame(result) });
      } catch (error) {
        if (error instanceof SemanticFailure) return failure('render', error.code);
        throw error;
      } finally {
        state = 'sealed';
        descriptor = undefined;
        chunks.length = 0;
      }
    },
    cancel() { if (state === 'reducing') cancelled = true; },
  };
}

export function createV5BoundedCapturedShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  let binding: ReturnType<typeof bindingFrom>;
  let lengths: number[] = [];
  let chunks: Uint8Array[] = [];
  let active = false;
  let closed = false;
  let cancelled = false;
  const stopped = new Error('host_cancelled');

  return {
    async execute(control, body) {
      if (control === dispose && body === '' && !active) {
        closed = true;
        binding = undefined;
        chunks = [];
        return success(null);
      }
      if (closed || active) return invalid();
      if (!binding) {
        const first = control === beginV5BoundedCapture ? decodeBoundedV5ComparisonFrame(body, 1_024) : undefined;
        binding = first && bindingFrom(first);
        if (!binding) return invalid();
        const widths = binding.render.frameByteLength;
        lengths = [binding.semanticConfiguration.byteLength, ...parts(binding.semanticBatch.byteLength),
          widths.renderConfiguration, ...parts(widths.renderBatch)];
        return success({ nextPart: 1 });
      }
      const index = chunks.length;
      if (index < lengths.length && control === command('acceptBoundV5SizedPart', index + 1)) {
        const frame = decodeV5ComparisonFrame(body, [lengths[index]!]);
        if (!frame) return invalid();
        chunks.push(frame);
        return success({ nextPart: index + 2 });
      }
      if (index !== lengths.length || control !== finish || body !== '') return invalid();

      active = true;
      try {
        const sourceCount = parts(binding.semanticBatch.byteLength).length;
        const sourceConfig = chunks[0]!;
        const sourceBatch = chunks.slice(1, sourceCount + 1);
        if (!await matchesV5CaptureDigest(ports, [sourceConfig], binding.semanticConfiguration.sha256) ||
            !await matchesV5CaptureDigest(ports, sourceBatch, binding.semanticBatch.sha256)) return invalid();
        const configuration = semanticConfigurationForReducer(sourceConfig, binding.zone);
        const result = await computeAndroidV5SemanticResultWithLength(
          configuration, joined(sourceBatch), binding.render.frameByteLength.semanticResult,
          { isCancelled: () => cancelled }, ports.yieldToHost,
        );
        if (!result) throw stopped;
        const plan = await planAndroidV5BoundedRichSelection({
          sha256: ports.sha256,
          async yieldToHost() {
            await ports.yieldToHost();
            if (cancelled) throw stopped;
          },
        }, {
          renderConfiguration: chunks[sourceCount + 1]!,
          renderBatch: joined(chunks.slice(sourceCount + 2)), semanticResult: result,
        }, binding.render, binding.mask, binding.units, binding.zone, binding.presentation);
        if (cancelled) throw stopped;
        return success({ plan: plan.plan, chunksBase64: plan.artifactBytes.map(encodeV5ComparisonFrame) });
      } catch (error) {
        if (error === stopped) return failure('host', 'host_cancelled');
        if (error instanceof SemanticFailure || error instanceof AndroidV5RichJsonSingletonFailure) {
          return failure('render', error.code);
        }
        throw error;
      } finally {
        active = false;
        closed = true;
        binding = undefined;
        chunks = [];
      }
    },
    cancel() {
      if (active) cancelled = true;
    },
  };
}
