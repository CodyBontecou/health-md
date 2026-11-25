import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import { renderAndroidV7ExpansionJsonPreview } from './internal/android-v7-expansion-json-preview.js';
import { renderAndroidV7FourFormatPreview } from './internal/android-v7-four-format-preview.js';
import { fields, parse, renderAndroidV7BodyJsonPreview, text } from './internal/android-v7-body-json-preview.js';
import { composeAndroidFolderPayload, renderAndroidV7FolderDestinationPreview } from './internal/android-v7-folder-destination-preview.js';
import { compactFolderLimits, framedFolderLimits, maximumFolderCaptureBytes, maximumFolderFileBytes } from './internal/android-v7-folder-limits.js';
import { androidV7FolderFormats, selectedV7FolderFormats } from './internal/android-v7-folder-format-selection.js';
import type { AndroidV7FolderFormat } from './internal/android-v7-folder-format-selection.js';

const maximumFrameBytes = 16_384;
const configure = '{"version":1,"op":"acceptV7BodyPreviewSettings"}';
const configureFramed = '{"version":1,"op":"acceptV7FramedFolderSettings"}';
const renderBody = '{"version":1,"op":"renderV7BodyPreview"}';
const renderFourFormats = '{"version":1,"op":"renderV7FourFormatPreview"}';
const renderDestination = '{"version":1,"op":"renderV7FolderDestinationPreview"}';
const baselineControl = /^\{"version":1,"op":"acceptV7FolderBaseline","format":"(markdown|bases|json|csv)","present":(true|false)\}(?![\s\S])/u;
const baselinePart = /^\{"version":1,"op":"acceptV7FolderBaselinePart","format":"(markdown|bases|json|csv)","offset":(0|[1-9]\d{0,5}),"present":(true|false),"last":(true|false)\}(?![\s\S])/u;
const readFile = /^\{"version":1,"op":"readV7FolderFile","format":"(markdown|bases|json|csv)","offset":(0|[1-9]\d{0,5})\}(?![\s\S])/u;
const renderExpansion = '{"version":1,"op":"renderV7ExpansionPreview"}';
const dispose = '{"version":1,"op":"disposeSession"}';
const composeV5 = '{"version":1,"op":"composeV5FolderDestination"}';
const beginV5 = /^\{"version":1,"op":"beginV5FolderComposition","mode":"(APPEND|UPDATE)","format":"(markdown|bases|json|csv)","baselineBytes":(null|0|[1-9]\d{0,5}),"payloadBytes":([1-9]\d{0,5})\}(?![\s\S])/u;
const partV5 = /^\{"version":1,"op":"acceptV5FolderCompositionPart","offset":(0|[1-9]\d{0,5})\}(?![\s\S])/u;
const readV5 = /^\{"version":1,"op":"readV5FolderCompositionPart","offset":(0|[1-9]\d{0,5})\}(?![\s\S])/u;
const finishV5 = '{"version":1,"op":"finishV5FolderComposition"}';
const v5DestinationFileBytes = 32_768;

function encode(bytes: Uint8Array): string {
  const text = encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/');
  return text.padEnd(Math.ceil(text.length / 4) * 4, '=');
}

function decode(text: string, maximumBytes = maximumFrameBytes): Uint8Array | undefined {
  if (!text.length || text.length > Math.ceil(maximumBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return undefined;
  const bytes = decodeBase64UrlNoPad(text.replace(/=+$/u, '').replaceAll('+', '-').replaceAll('/', '_'));
  return bytes && bytes.length <= maximumBytes && encode(bytes) === text ? bytes : undefined;
}

const success = (result: string | Readonly<Record<string, string | number>> | null) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });

async function composeV5Destination(body: string): Promise<Uint8Array> {
  const input = decode(body, maximumFolderCaptureBytes);
  if (!input) throw new Error('invalid_request');
  const request = fields(await parse(input, maximumFolderCaptureBytes), ['mode', 'format', 'baseline', 'payload']);
  const mode = text(request.get('mode'));
  const format = text(request.get('format'));
  const baseline = request.get('baseline');
  const payload = encodeUtf8(text(request.get('payload')));
  const prior = baseline?.kind === 'null' ? null : encodeUtf8(text(baseline));
  if ((mode !== 'APPEND' && mode !== 'UPDATE') ||
      !androidV7FolderFormats.some(candidate => candidate === format) ||
      !payload || payload.length === 0 || payload.length > v5DestinationFileBytes ||
      prior === undefined || (prior?.length ?? 0) > v5DestinationFileBytes) throw new Error('invalid_request');
  return composeAndroidFolderPayload(mode, format === 'markdown' || format === 'bases', prior, payload, v5DestinationFileBytes);
}

/** One bounded read-only comparison. The renderer uses no native capability. */
export function createV7BodyPreviewControl(): DailyShadowControl {
  let settings: Uint8Array | undefined;
  const baseline = new Map<AndroidV7FolderFormat, Uint8Array | null>();
  let baselineBytes = 0;
  let framed = false;
  let selected: readonly AndroidV7FolderFormat[] = [];
  let state: 'new' | 'configured' | 'rendering' | 'reading' | 'v5-receiving' | 'v5-reading' | 'finished' | 'disposed' = 'new';
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let v5Input: { mode: 'APPEND' | 'UPDATE'; markdown: boolean; baselineBytes: number | null; bytes: Uint8Array } | undefined;
  let v5Output: Uint8Array | undefined;
  let v5Offset = 0;
  let result: Partial<Record<AndroidV7FolderFormat, Uint8Array>> = {};
  let resultFormats: readonly AndroidV7FolderFormat[] = [];
  let resultIndex = 0;
  let resultOffset = 0;
  let cancelled = false;
  function clearInput() {
    settings = undefined;
    baseline.clear();
    pending = [];
    pendingBytes = 0;
    v5Input = undefined;
    v5Output = undefined;
    v5Offset = 0;
  }

  function handleFramedV5(control: string, body: string): string | undefined {
    if (state === 'new') {
      const begin = beginV5.exec(control);
      if (!begin) return undefined;
      const baselineBytes = begin[3] === 'null' ? null : Number(begin[3]);
      const payloadBytes = Number(begin[4]);
      if (body || (baselineBytes ?? 0) > framedFolderLimits.file || payloadBytes > v5DestinationFileBytes) {
        return failure('render', 'invalid_request');
      }
      v5Input = {
        mode: begin[1] === 'APPEND' ? 'APPEND' : 'UPDATE',
        markdown: begin[2] === 'markdown' || begin[2] === 'bases',
        baselineBytes,
        bytes: new Uint8Array((baselineBytes ?? 0) + payloadBytes),
      };
      state = 'v5-receiving';
      return success(null);
    }
    if (state === 'v5-receiving' && v5Input) {
      if (control === finishV5 && !body && v5Offset === v5Input.bytes.length) {
        try {
          const { mode, markdown, baselineBytes, bytes } = v5Input;
          const payload = bytes.subarray(baselineBytes ?? 0);
          if (decodeUtf8(payload) === undefined) throw new Error('invalid_request');
          const prior = baselineBytes === null ? null : bytes.subarray(0, baselineBytes);
          v5Output = composeAndroidFolderPayload(mode, markdown, prior, payload, framedFolderLimits.file);
          v5Input = undefined;
          v5Offset = 0;
          state = 'v5-reading';
          return success({ bytes: v5Output.length });
        } catch {
          clearInput();
          state = 'finished';
          return failure('render', 'invalid_request');
        }
      }
      const part = partV5.exec(control);
      const size = Math.min(maximumFolderFileBytes, v5Input.bytes.length - v5Offset);
      if (!part || Number(part[1]) !== v5Offset || size === 0) return failure('render', 'invalid_request');
      const bytes = decode(body, size);
      if (!bytes || bytes.length !== size) return failure('render', 'invalid_request');
      v5Input.bytes.set(bytes, v5Offset);
      v5Offset += size;
      return success(null);
    }
    if (state === 'v5-reading' && v5Output) {
      const read = readV5.exec(control);
      if (!read || body || Number(read[1]) !== v5Offset) return failure('render', 'invalid_request');
      const end = Math.min(v5Offset + maximumFolderFileBytes, v5Output.length);
      const chunk = encode(v5Output.subarray(v5Offset, end));
      v5Offset = end;
      if (end === v5Output.length) {
        v5Output = undefined;
        v5Offset = 0;
        state = 'new';
      }
      return success(chunk);
    }
    return undefined;
  }

  function acceptBaselinePart(match: RegExpExecArray, body: string): string {
    const format = selected[baseline.size];
    const present = match[3] === 'true';
    const last = match[4] === 'true';
    if (!format || match[1] !== format || Number(match[2]) !== pendingBytes ||
        (!present && (pendingBytes !== 0 || !last || body !== ''))) return failure('render', 'invalid_request');
    const chunk = body === '' ? new Uint8Array(0) : decode(body, maximumFolderFileBytes);
    if (!chunk || (!last && (chunk.length !== maximumFolderFileBytes || pendingBytes + chunk.length === framedFolderLimits.file)) ||
        (chunk.length === 0 && pendingBytes !== 0) ||
        pendingBytes + chunk.length > framedFolderLimits.file ||
        baselineBytes + chunk.length > framedFolderLimits.total) return failure('render', 'invalid_request');

    pending.push(chunk);
    pendingBytes += chunk.length;
    baselineBytes += chunk.length;
    if (last) {
      if (present) {
        const bytes = new Uint8Array(pendingBytes);
        let offset = 0;
        for (const part of pending) {
          bytes.set(part, offset);
          offset += part.length;
        }
        baseline.set(format, bytes);
      } else baseline.set(format, null);
      pending = [];
      pendingBytes = 0;
    }
    return success(null);
  }

  function readResult(control: string, body: string): string {
    const match = readFile.exec(control);
    const format = resultFormats[resultIndex];
    if (!format || !match || body || match[1] !== format || Number(match[2]) !== resultOffset) {
      return failure('render', 'invalid_request');
    }
    const file = result[format]!;
    const end = Math.min(resultOffset + maximumFolderFileBytes, file.length);
    const chunk = encode(file.subarray(resultOffset, end));
    resultOffset = end;
    if (end === file.length) {
      delete result[format];
      resultIndex++;
      resultOffset = 0;
      if (resultIndex === resultFormats.length) state = 'finished';
    }
    return success(chunk);
  }

  return {
    async execute(control, body) {
      if (control === dispose && body === '' && state !== 'rendering' && state !== 'disposed') {
        clearInput();
        result = {};
        state = 'disposed';
        return success(null);
      }
      const v5Reply = handleFramedV5(control, body);
      if (v5Reply !== undefined) return v5Reply;
      if (control === composeV5 && state === 'new') {
        state = 'rendering';
        try {
          const bytes = await composeV5Destination(body);
          return cancelled ? failure('host', 'host_cancelled') : success(encode(bytes));
        } catch {
          return cancelled ? failure('host', 'host_cancelled') : failure('render', 'invalid_request');
        } finally {
          state = cancelled ? 'finished' : 'new';
        }
      }
      if ((control === configure || control === configureFramed) && state === 'new') {
        const bytes = decode(body);
        if (!bytes) return failure('render', 'invalid_request');
        if (control === configureFramed) {
          // Preserve render-stage settings validation while checking framed upload order.
          let formats: readonly AndroidV7FolderFormat[];
          try {
            formats = selectedV7FolderFormats(fields(await parse(bytes)));
          } catch {
            formats = [];
          }
          if (state !== 'new') return failure('render', 'invalid_request');
          selected = formats;
        }
        settings = bytes;
        framed = control === configureFramed;
        state = 'configured';
        return success(null);
      }
      if (state === 'reading') return readResult(control, body);
      if (state !== 'configured' || !settings) return failure('render', 'invalid_request');
      const part = framed ? baselinePart.exec(control) : null;
      if (part) return acceptBaselinePart(part, body);
      const file = framed ? null : baselineControl.exec(control);
      if (file) {
        const format = file[1] as AndroidV7FolderFormat;
        if (baseline.has(format)) return failure('render', 'invalid_request');
        const present = file[2] === 'true';
        if (!present && body !== '') return failure('render', 'invalid_request');
        const bytes = present ? (body ? decode(body, maximumFolderFileBytes) : new Uint8Array(0)) : null;
        if (bytes === undefined || baselineBytes + (bytes?.length ?? 0) > compactFolderLimits.total) {
          return failure('render', 'invalid_request');
        }
        baseline.set(format, bytes);
        baselineBytes += bytes?.length ?? 0;
        return success(null);
      }
      if (control !== renderBody && control !== renderExpansion && control !== renderFourFormats && control !== renderDestination) {
        return failure('render', 'invalid_request');
      }
      const fourFormats = control === renderFourFormats || control === renderDestination;
      if (framed && !fourFormats) return failure('render', 'invalid_request');
      const limits = framed ? framedFolderLimits : compactFolderLimits;
      const capture = decode(body, fourFormats ? maximumFolderCaptureBytes : maximumFrameBytes);
      state = 'rendering';
      try {
        if (!capture) return failure('render', 'invalid_request');
        if (pendingBytes !== 0 || (control !== renderDestination && baseline.size)) return failure('render', 'invalid_request');
        if (fourFormats) {
          let files;
          if (control === renderDestination) {
            files = await renderAndroidV7FolderDestinationPreview(settings, capture, Object.fromEntries(baseline), limits);
          } else {
            files = await renderAndroidV7FourFormatPreview(settings, capture, limits);
          }
          if (cancelled) return failure('host', 'host_cancelled');
          const entries = Object.entries(files);
          if (framed) {
            result = files;
            resultFormats = androidV7FolderFormats.filter(format => files[format] !== undefined);
            state = 'reading';
            return success(Object.fromEntries(entries.map(([format, bytes]) => [format, bytes.length])));
          }
          return success(Object.fromEntries(entries.map(([format, bytes]) => [format, encode(bytes)])));
        }
        const renderer = control === renderExpansion ? renderAndroidV7ExpansionJsonPreview : renderAndroidV7BodyJsonPreview;
        const output = await renderer(settings, capture);
        if (cancelled) return failure('host', 'host_cancelled');
        return success(encode(output));
      } catch {
        return cancelled ? failure('host', 'host_cancelled') : failure('render', 'invalid_request');
      } finally {
        clearInput();
        if (state === 'rendering') state = 'finished';
      }
    },
    cancel() {
      if (state === 'rendering') cancelled = true;
      if (state === 'configured' || state === 'reading' || state === 'v5-receiving' || state === 'v5-reading') {
        clearInput();
        result = {};
        state = 'finished';
      }
    },
  };
}
