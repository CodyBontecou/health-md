import { invalid, text } from './android-v7-body-json-preview.js';
import type { Fields } from './android-v7-body-json-preview.js';

const formats = [
  ['MARKDOWN', 'markdown'],
  ['OBSIDIAN_BASES', 'bases'],
  ['JSON', 'json'],
  ['CSV', 'csv'],
] as const;

export type AndroidV7FolderFormat = typeof formats[number][1];
export const androidV7FolderFormats = formats.map(([, key]) => key);

export function selectedV7FolderFormats(saved: Fields): readonly AndroidV7FolderFormat[] {
  const rawPrimary = saved.get('exportFormat');
  const primary = rawPrimary === undefined ? 'MARKDOWN' : text(rawPrimary);
  if (!formats.some(([name]) => name === primary)) invalid();

  const mask = saved.get('exportFormats');
  if (mask === undefined) return ['markdown'];
  if (mask.kind !== 'array' || mask.items.length === 0 || mask.items.length > formats.length) invalid();
  const requested = new Set(mask.items.map(text));
  const ordered = formats.filter(([name]) => requested.has(name)).map(([, key]) => key);
  if (ordered.length !== mask.items.length) invalid();
  return ordered;
}
