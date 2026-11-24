import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import { decodeUtf8 } from '../encoding/utf8.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import {
  AndroidV5RichJsonSingletonFailure, androidV5FourFormatFrameSizes, androidV5RichCsvFrameSizes,
  androidV5RichJsonCsvFrameSizes, androidV5RichJsonFrameSizes,
  androidV5MarkdownBasesFrameSizes, planAndroidV5NativeBoundKotlinMarkdownBases,
  androidV5MeasuredRichSelections, planAndroidV5NativeBoundRichSelection,
  planAndroidV5NativeBoundRichCsv,
  planAndroidV5NativeBoundKotlinFourFormats, planAndroidV5NativeBoundRichJson, planAndroidV5NativeSizedRichJsonCsv,
  type AndroidV5NativeSizedRichJsonCsvBinding, type AndroidV5RichJsonSingletonPorts,
} from './android-v5-rich-json-singleton-plan.js';

const bindingLength = 488;
const batchChunkLength = 65_536;
type FrameLengths = readonly number[];
const dispose = '{"version":1,"op":"disposeSession"}';

export function encodeV5ComparisonFrame(bytes: Uint8Array): string {
  const text = encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/');
  return text.padEnd(Math.ceil(text.length / 4) * 4, '=');
}

export function decodeV5ComparisonFrame(text: string, lengths: readonly number[]): Uint8Array | undefined {
  if (!lengths.some(length => text.length === Math.ceil(length / 3) * 4)) return undefined;
  const bytes = decodeBoundedV5ComparisonFrame(text, Math.max(...lengths));
  return bytes !== undefined && lengths.includes(bytes.length) ? bytes : undefined;
}

export function decodeBoundedV5ComparisonFrame(text: string, maximum: number): Uint8Array | undefined {
  if (text.length > Math.ceil(maximum / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return undefined;
  const bytes = decodeBase64UrlNoPad(text.replace(/=+$/u, '').replaceAll('+', '-').replaceAll('/', '_'));
  return bytes !== undefined && bytes.length <= maximum && encodeV5ComparisonFrame(bytes) === text ? bytes : undefined;
}

const success = (result: unknown) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });

function frameLengths({ renderConfiguration, renderBatch, semanticResult }: {
  readonly renderConfiguration: number;
  readonly renderBatch: number;
  readonly semanticResult: number;
}): FrameLengths {
  const parts = renderBatch <= batchChunkLength ? [renderBatch] : [batchChunkLength, renderBatch - batchChunkLength];
  return [bindingLength, renderConfiguration, ...parts, semanticResult];
}

/** One private native-owned receipt. The host supplies custody, digests and scheduling. */
export function createV5FourFormatShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  return createV5NativeBoundShadowControl(ports, androidV5FourFormatFrameSizes.map(frameLengths),
    'acceptBoundV5FourFormatsPart', 'planBoundV5FourFormats', planAndroidV5NativeBoundKotlinFourFormats);
}

export function createV5MarkdownBasesShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  return createV5NativeBoundShadowControl(ports, androidV5MarkdownBasesFrameSizes.map(frameLengths),
    'acceptBoundV5MarkdownBasesPart', 'planBoundV5MarkdownBases', planAndroidV5NativeBoundKotlinMarkdownBases);
}

export const v5MeasuredSelectionControls = androidV5MeasuredRichSelections.map(selection => {
  const label = selection.units === 'metric' ? 'MetricSelection' : 'Selection';
  const accept = `acceptBoundV5${label}${selection.mask}Part`;
  const finish = `planBoundV5${label}${selection.mask}`;
  const shapes = selection.shapes.map(frameLengths);
  return [accept, finish, shapes[0]!.length - 1, (ports: AndroidV5RichJsonSingletonPorts) =>
    createV5NativeBoundShadowControl(ports, shapes, accept, finish,
      (nativePorts, frames, binding) => planAndroidV5NativeBoundRichSelection(nativePorts, frames, binding, selection)),
  ] as const;
});

/** Comparison of a native-bound rich JSON/CSV pair, with a separate command surface. */
export function createV5RichPairShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  return createV5NativeBoundShadowControl(ports, androidV5RichJsonCsvFrameSizes.map(frameLengths),
    'acceptBoundV5RichPairPart', 'planBoundV5RichPair', planAndroidV5NativeSizedRichJsonCsv);
}

/** JSON-only comparison for the measured native-owned shapes. */
export function createV5RichJsonShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  return createV5NativeBoundShadowControl(ports, androidV5RichJsonFrameSizes.map(frameLengths),
    'acceptBoundV5RichJsonPart', 'planBoundV5RichJson', async (nativePorts, frames, binding) => {
      const { plan, artifactBytes } = await planAndroidV5NativeBoundRichJson(nativePorts, frames, binding);
      return { plan, artifactBytes: [artifactBytes] };
    });
}

export function createV5RichCsvShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  return createV5NativeBoundShadowControl(ports, androidV5RichCsvFrameSizes.map(frameLengths),
    'acceptBoundV5RichCsvPart', 'planBoundV5RichCsv', planAndroidV5NativeBoundRichCsv);
}

function createV5NativeBoundShadowControl(
  ports: AndroidV5RichJsonSingletonPorts,
  shapes: readonly FrameLengths[],
  acceptOperation: string,
  finishOperation: string,
  plan: (
    ports: AndroidV5RichJsonSingletonPorts,
    frames: Parameters<typeof planAndroidV5NativeBoundRichJson>[1],
    binding: AndroidV5NativeSizedRichJsonCsvBinding,
  ) => Promise<{ readonly plan: unknown; readonly artifactBytes: readonly Uint8Array[] }>,
): DailyShadowControl {
  const chunks: Uint8Array[] = [];
  let eligible = shapes;
  const finish = JSON.stringify({ version: 1, op: finishOperation });
  let state: 'receiving' | 'running' | 'sealed' | 'disposed' = 'receiving';
  let cancelled = false;
  const stopped = new Error('host_cancelled');
  return {
    async execute(control, body) {
      if (control === dispose && body === '' && (state === 'receiving' || state === 'sealed')) {
        chunks.length = 0;
        state = 'disposed';
        return success(null);
      }
      if (state !== 'receiving') return failure('render', 'invalid_request');
      const index = chunks.length;
      if (control === JSON.stringify({ version: 1, op: acceptOperation, index })) {
        const lengths = eligible.flatMap(shape => index < shape.length ? [shape[index]!] : []);
        const frame = decodeV5ComparisonFrame(body, lengths);
        if (frame === undefined) return failure('render', 'invalid_request');
        eligible = eligible.filter(lengths => lengths[index] === frame.length);
        chunks.push(frame);
        return success({ nextPart: chunks.length });
      }
      if (!eligible.some(shape => shape.length === index) || control !== finish || body !== '') {
        return failure('render', 'invalid_request');
      }
      state = 'running';
      try {
        const text = decodeUtf8(chunks[0]!);
        if (text === undefined) return failure('render', 'invalid_request');
        let binding: AndroidV5NativeSizedRichJsonCsvBinding;
        try { binding = JSON.parse(text); } catch { return failure('render', 'invalid_request'); }
        if (JSON.stringify(binding) !== text) return failure('render', 'invalid_request');
        let renderBatch = chunks[2]!;
        if (index === 5) {
          renderBatch = new Uint8Array(batchChunkLength + chunks[3]!.length);
          renderBatch.set(chunks[2]!);
          renderBatch.set(chunks[3]!, batchChunkLength);
        }
        const result = await plan({
          sha256: ports.sha256,
          async yieldToHost() {
            await ports.yieldToHost();
            if (cancelled) throw stopped;
          },
        }, { renderConfiguration: chunks[1]!, renderBatch, semanticResult: chunks[index - 1]! }, binding);
        if (cancelled) throw stopped;
        return success({ plan: result.plan, chunksBase64: result.artifactBytes.map(encodeV5ComparisonFrame) });
      } catch (error) {
        if (error === stopped) return failure('host', 'host_cancelled');
        if (error instanceof AndroidV5RichJsonSingletonFailure) return failure('render', error.code);
        throw error;
      } finally {
        chunks.length = 0;
        state = 'sealed';
      }
    },
    cancel() {
      if (state === 'running') cancelled = true;
    },
  };
}
