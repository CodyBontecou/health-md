import { decodeBase64UrlNoPad } from '../encoding/base64-url-decode.js';
import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import type { DailyShadowControl } from './daily-shadow-control.js';
import { renderAndroidV7ExpansionJsonPreview } from './internal/android-v7-expansion-json-preview.js';
import { renderAndroidV7FourFormatPreview } from './internal/android-v7-four-format-preview.js';
import { renderAndroidV7BodyJsonPreview } from './internal/android-v7-body-json-preview.js';

const maximumFrameBytes = 16_384;
const configure = '{"version":1,"op":"acceptV7BodyPreviewSettings"}';
const renderBody = '{"version":1,"op":"renderV7BodyPreview"}';
const renderFourFormats = '{"version":1,"op":"renderV7FourFormatPreview"}';
const renderExpansion = '{"version":1,"op":"renderV7ExpansionPreview"}';
const dispose = '{"version":1,"op":"disposeSession"}';

function encode(bytes: Uint8Array): string {
  const text = encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/');
  return text.padEnd(Math.ceil(text.length / 4) * 4, '=');
}

function decode(text: string): Uint8Array | undefined {
  if (!text.length || text.length > Math.ceil(maximumFrameBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return undefined;
  const bytes = decodeBase64UrlNoPad(text.replace(/=+$/u, '').replaceAll('+', '-').replaceAll('/', '_'));
  return bytes && bytes.length <= maximumFrameBytes && encode(bytes) === text ? bytes : undefined;
}

const success = (result: string | Readonly<Record<string, string>> | null) => JSON.stringify({ ok: true, result });
const failure = (stage: 'host' | 'render', code: string) =>
  JSON.stringify({ ok: false, error: { stage, code, message: code } });

/** One bounded read-only comparison. The renderer uses no native capability. */
export function createV7BodyPreviewControl(): DailyShadowControl {
  let settings: Uint8Array | undefined;
  let state: 'new' | 'configured' | 'rendering' | 'finished' | 'disposed' = 'new';
  let cancelled = false;
  return {
    async execute(control, body) {
      if (control === dispose && body === '' && state !== 'rendering' && state !== 'disposed') {
        settings = undefined;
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
      if ((control !== renderBody && control !== renderExpansion && control !== renderFourFormats) || state !== 'configured' || !settings) return failure('render', 'invalid_request');
      const capture = decode(body);
      state = 'rendering';
      try {
        if (!capture) return failure('render', 'invalid_request');
        if (control === renderFourFormats) {
          const files = await renderAndroidV7FourFormatPreview(settings, capture);
          if (cancelled) return failure('host', 'host_cancelled');
          const entries = Object.entries(files);
          if (entries.reduce((total, [, bytes]) => total + bytes.length, 0) > 65_536) return failure('render', 'invalid_request');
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
        state = 'finished';
      }
    },
    cancel() {
      if (state === 'rendering') cancelled = true;
    },
  };
}
