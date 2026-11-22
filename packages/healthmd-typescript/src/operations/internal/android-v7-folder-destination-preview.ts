import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';
import { mergeAndroidMarkdown } from '../../render/android-markdown-merge.js';
import { fields, invalid, object, parse, pretty, text } from './android-v7-body-json-preview.js';
import { renderAndroidV7FourFormatPreview } from './android-v7-four-format-preview.js';
import { compactFolderLimits } from './android-v7-folder-limits.js';

import type { FolderLimits } from './android-v7-folder-limits.js';

export const androidV7FolderFormats = ['markdown', 'bases', 'json', 'csv'] as const;
export type AndroidV7FolderFormat = typeof androidV7FolderFormats[number];
/** Null represents native confirmation that the path is absent. An empty file has zero bytes. */
export type AndroidV7FolderBaseline = Readonly<Record<AndroidV7FolderFormat, Uint8Array | null>>;

/** Renders an Append or Update preview from an already captured native destination baseline. */
export async function renderAndroidV7FolderDestinationPreview(
  settings: Uint8Array,
  capture: Uint8Array,
  baseline: AndroidV7FolderBaseline,
  limits: FolderLimits = compactFolderLimits,
) {
  const configuration = await parse(settings);
  if (configuration.kind !== 'object') invalid();
  const mode = text(fields(configuration).get('writeMode'));
  if (mode !== 'APPEND' && mode !== 'UPDATE') invalid();
  const payloadSettings = encodeUtf8(pretty(object(configuration.entries.filter(member => member.key !== 'writeMode'))));
  if (!payloadSettings) invalid();

  if (Object.keys(baseline).length !== androidV7FolderFormats.length || androidV7FolderFormats.some(format => !Object.hasOwn(baseline, format))) invalid();
  let baselineBytes = 0;
  for (const format of androidV7FolderFormats) {
    const prior = baseline[format];
    if (prior === null) continue;
    if (!(prior instanceof Uint8Array) || prior.length > limits.file) invalid();
    baselineBytes += prior.length;
  }
  if (baselineBytes > limits.total) invalid();

  const generated = await renderAndroidV7FourFormatPreview(payloadSettings, capture, limits);
  let resultBytes = 0;
  for (const format of androidV7FolderFormats) {
    const prior = baseline[format];
    if (prior !== null) {
      const existing = decodeUtf8(prior);
      if (existing === undefined) invalid();
      if (mode === 'APPEND' || format === 'markdown' || format === 'bases') {
        const payload = decodeUtf8(generated[format]);
        if (payload === undefined) invalid();
        const output = encodeUtf8(mode === 'APPEND' ? existing + '\n' + payload : mergeAndroidMarkdown(existing, payload));
        if (!output || output.length > limits.file) invalid();
        generated[format] = output;
      }
    }
    resultBytes += generated[format].length;
  }
  if (resultBytes > limits.total) invalid();
  return generated;
}
