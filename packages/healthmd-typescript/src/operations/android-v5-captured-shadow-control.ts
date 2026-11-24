import { decodeUtf8 } from '../encoding/utf8.js';
import { SemanticFailure } from '../domain/android-frozen-sdk.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import { computeAndroidV5RichSemanticResult } from './android-v5-rich-semantic-result.js';
import type { AndroidV5RichJsonSingletonPorts } from './android-v5-rich-json-singleton-plan.js';
import {
  createV5FourFormatShadowControl, createV5RichCsvShadowControl, createV5RichJsonShadowControl, createV5RichPairShadowControl,
  createV5MarkdownBasesShadowControl,
  v5MeasuredSelectionControls,
  decodeV5ComparisonFrame, encodeV5ComparisonFrame,
} from './android-v5-native-bound-shadow-control.js';

const command = (op: string, index?: number) => JSON.stringify({ version: 1, op, index });
const success = (result: unknown) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });
const invalid = () => failure('render', 'invalid_request');
const dispose = command('disposeSession');
const semanticLengths = [[159], [1954], [65_536], [12_196, 12_197, 12_199, 12_200]];
const formats = [
  ['acceptBoundV5FourFormatsPart', 'planBoundV5FourFormats', 4, createV5FourFormatShadowControl],
  ['acceptBoundV5MarkdownBasesPart', 'planBoundV5MarkdownBases', 3, createV5MarkdownBasesShadowControl],
  ['acceptBoundV5RichPairPart', 'planBoundV5RichPair', 4, createV5RichPairShadowControl],
  ['acceptBoundV5RichJsonPart', 'planBoundV5RichJson', 4, createV5RichJsonShadowControl],
  ['acceptBoundV5RichCsvPart', 'planBoundV5RichCsv', 3, createV5RichCsvShadowControl],
  ...v5MeasuredSelectionControls,
] as const;

async function matchesDigest(ports: AndroidV5RichJsonSingletonPorts, frames: readonly Uint8Array[], expected: string) {
  const handle = await ports.sha256.create();
  let finished = false;
  try {
    for (const frame of frames) await ports.sha256.update(handle, frame);
    const digest = await ports.sha256.finish(handle);
    finished = true;
    return digest === expected;
  } finally {
    if (!finished) await ports.sha256.discard(handle);
  }
}

/** Native capture goes through TypeScript reduction before the existing bound renderer. */
export function createV5CapturedShadowControl(ports: AndroidV5RichJsonSingletonPorts): DailyShadowControl {
  const chunks: Uint8Array[] = [];
  let semantic: Uint8Array | undefined;
  let render: DailyShadowControl | undefined;
  let format: typeof formats[number] | undefined;
  let state: 'receiving' | 'reducing' | 'rendering' | 'finishing' | 'sealed' | 'disposed' = 'receiving';
  let cancelled = false;
  let renderIndex = 0;

  return {
    async execute(control, body) {
      if (control === dispose && body === '' && state !== 'reducing' && state !== 'finishing' && state !== 'disposed') {
        const response = render ? await render.execute(control, body) : success(null);
        chunks.length = 0;
        semantic = undefined;
        state = 'disposed';
        return response;
      }
      if (state === 'receiving') {
        const index = chunks.length;
        if (index < 4 && control === command('acceptV5CapturedSemanticPart', index)) {
          const frame = decodeV5ComparisonFrame(body, semanticLengths[index]!);
          if (!frame) return invalid();
          chunks.push(frame);
          return success({ nextPart: chunks.length });
        }
        if (index !== 4 || control !== command('produceV5CapturedSemantic') || body !== '') return invalid();
        state = 'reducing';
        try {
          const identity = decodeUtf8(chunks[0]!);
          const match = identity?.match(/^\{"configuration":"([0-9a-f]{64})","batch":"([0-9a-f]{64})"\}$/u);
          if (!match || !await matchesDigest(ports, [chunks[1]!], match[1]!) ||
              !await matchesDigest(ports, chunks.slice(2), match[2]!)) return invalid();
          const batch = new Uint8Array(chunks[2]!.length + chunks[3]!.length);
          batch.set(chunks[2]!);
          batch.set(chunks[3]!, chunks[2]!.length);
          const result = await computeAndroidV5RichSemanticResult(
            chunks[1]!, batch, { isCancelled: () => cancelled }, ports.yieldToHost,
          );
          if (!result || cancelled) return failure('host', 'host_cancelled');
          semantic = result;
          state = 'rendering';
          return success(null);
        } catch (error) {
          if (error instanceof SemanticFailure) return failure('render', error.code);
          throw error;
        } finally {
          chunks.length = 0;
          if (state === 'reducing') state = 'sealed';
        }
      }
      if (state !== 'rendering' || !semantic) return invalid();
      if (!render) {
        format = formats.find(entry => control === command(entry[0], 0));
        if (!format) return invalid();
        render = format[3](ports);
      }
      const [accept, finish, semanticIndex] = format!;
      if (renderIndex < semanticIndex && control === command(accept, renderIndex)) {
        const response = await render.execute(control, body);
        if (JSON.parse(response).ok === true) renderIndex++;
        return response;
      }
      if (renderIndex !== semanticIndex || control !== command(finish) || body !== '') return invalid();
      state = 'finishing';
      try {
        const admitted = await render.execute(command(accept, semanticIndex), encodeV5ComparisonFrame(semantic));
        if (JSON.parse(admitted).ok !== true) return admitted;
        if (cancelled) return failure('host', 'host_cancelled');
        return await render.execute(control, body);
      } finally {
        semantic = undefined;
        state = 'sealed';
      }
    },
    cancel() {
      if (state === 'reducing' || state === 'finishing') {
        cancelled = true;
        render?.cancel();
      }
    },
  };
}
