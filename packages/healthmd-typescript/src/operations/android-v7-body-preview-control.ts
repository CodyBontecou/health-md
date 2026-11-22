import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import { renderAndroidV7ExpansionJsonPreview } from './internal/android-v7-expansion-json-preview.js';
import { renderAndroidV7FourFormatPreview } from './internal/android-v7-four-format-preview.js';
import { renderAndroidV7BodyJsonPreview } from './internal/android-v7-body-json-preview.js';
import { renderAndroidV7FolderDestinationPreview } from './internal/android-v7-folder-destination-preview.js';
import { maximumFolderCaptureBytes, maximumFolderFileBytes, maximumFolderTotalBytes } from './internal/android-v7-folder-limits.js';
import type { AndroidV7FolderFormat } from './internal/android-v7-folder-destination-preview.js';

const maximumFrameBytes = 16_384;
const configure = '{"version":1,"op":"acceptV7BodyPreviewSettings"}';
const renderBody = '{"version":1,"op":"renderV7BodyPreview"}';
const renderFourFormats = '{"version":1,"op":"renderV7FourFormatPreview"}';
const renderDestination = '{"version":1,"op":"renderV7FolderDestinationPreview"}';
const baselineControl = /^\{"version":1,"op":"acceptV7FolderBaseline","format":"(markdown|bases|json|csv)","present":(true|false)\}(?![\s\S])/u;
const renderExpansion = '{"version":1,"op":"renderV7ExpansionPreview"}';
const dispose = '{"version":1,"op":"disposeSession"}';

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

const success = (result: string | Readonly<Record<string, string>> | null) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });

/** One bounded read-only comparison. The renderer uses no native capability. */
export function createV7BodyPreviewControl(): DailyShadowControl {
  let settings: Uint8Array | undefined;
  const baseline = new Map<AndroidV7FolderFormat, Uint8Array | null>();
  let baselineBytes = 0;
  let state: 'new' | 'configured' | 'rendering' | 'finished' | 'disposed' = 'new';
  let cancelled = false;
  return {
    async execute(control, body) {
      if (control === dispose && body === '' && state !== 'rendering' && state !== 'disposed') {
        settings = undefined;
        baseline.clear();
        state = 'disposed';
        return success(null);
      }
      if (control === configure && state === 'new') {
        const bytes = decode(body);
        if (!bytes) return failure('render', 'invalid_request');
        settings = bytes;
        state = 'configured';
        return success(null);
      }
      if (state !== 'configured' || !settings) return failure('render', 'invalid_request');
      const file = baselineControl.exec(control);
      if (file) {
        const format = file[1] as AndroidV7FolderFormat;
        if (baseline.has(format)) return failure('render', 'invalid_request');
        const present = file[2] === 'true';
        if (!present && body !== '') return failure('render', 'invalid_request');
        const bytes = present ? (body ? decode(body, maximumFolderFileBytes) : new Uint8Array(0)) : null;
        if (bytes === undefined || baselineBytes + (bytes?.length ?? 0) > maximumFolderTotalBytes) {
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
      const capture = decode(body, fourFormats ? maximumFolderCaptureBytes : maximumFrameBytes);
      state = 'rendering';
      try {
        if (!capture) return failure('render', 'invalid_request');
        if (control !== renderDestination && baseline.size) return failure('render', 'invalid_request');
        if (fourFormats) {
          let files;
          if (control === renderDestination) {
            const markdown = baseline.get('markdown');
            const bases = baseline.get('bases');
            const json = baseline.get('json');
            const csv = baseline.get('csv');
            if (markdown === undefined || bases === undefined || json === undefined || csv === undefined) {
              return failure('render', 'invalid_request');
            }
            files = await renderAndroidV7FolderDestinationPreview(settings, capture, { markdown, bases, json, csv });
          } else {
            files = await renderAndroidV7FourFormatPreview(settings, capture);
          }
          if (cancelled) return failure('host', 'host_cancelled');
          const entries = Object.entries(files);
          if (entries.reduce((total, [, bytes]) => total + bytes.length, 0) > maximumFolderTotalBytes) return failure('render', 'invalid_request');
          return success(Object.fromEntries(entries.map(([format, bytes]) => [format, encode(bytes)])));
        }
        const renderer = control === renderExpansion ? renderAndroidV7ExpansionJsonPreview : renderAndroidV7BodyJsonPreview;
        const output = await renderer(settings, capture);
        if (cancelled) return failure('host', 'host_cancelled');
        return success(encode(output));
      } catch {
        return cancelled ? failure('host', 'host_cancelled') : failure('render', 'invalid_request');
      } finally {
        settings = undefined;
        baseline.clear();
        state = 'finished';
      }
    },
    cancel() {
      if (state === 'rendering') cancelled = true;
    },
  };
}
