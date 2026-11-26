import { createHash } from 'node:crypto';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { renderScopedNoteFrontmatter, renderScopedNoteSections } from '../../render/scoped-note-frontmatter.js';

// Two native 8 MiB inputs can expand during JSON escaping and block/section serialization.
const maximumPlanBytes = 256 * 1024 ** 2;
const chunkBytes = 64 * 1024;

export async function readScopedNotePlan(header, receive) {
  if (header === null || typeof header !== 'object' || Array.isArray(header) ||
      Object.keys(header).length !== 3 ||
      !['frontmatter', 'sections'].includes(header.kind) ||
      !Number.isSafeInteger(header.byteCount) || header.byteCount < 1 ||
      header.byteCount > maximumPlanBytes ||
      typeof header.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(header.sha256)) {
    throw Error('invalid scoped note plan header');
  }
  const { kind, byteCount } = header;
  const hash = createHash('sha256');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const parts = [];
  let remaining = byteCount;
  while (remaining !== 0) {
    const frame = await receive();
    const expected = Math.min(remaining, chunkBytes);
    if (Object.keys(frame).length !== 1) throw Error('invalid scoped note plan chunk');
    const bytes = decodePrivateBase64(frame.chunk, expected);
    if (bytes.length !== expected) throw Error('truncated scoped note plan chunk');
    hash.update(bytes);
    parts.push(decoder.decode(bytes, { stream: true }));
    remaining -= bytes.length;
  }
  const end = await receive();
  if (Object.keys(end).length !== 1 || end.end !== true ||
      hash.digest('hex') !== header.sha256) {
    throw Error('invalid scoped note plan end');
  }
  parts.push(decoder.decode());
  return { kind, plan: JSON.parse(parts.join('')) };
}

export function scopedNoteStageDigest({ kind, plan }) {
  const rendered = kind === 'sections' ? renderScopedNoteSections(plan) : renderScopedNoteFrontmatter(plan);
  const stageBytes = Buffer.byteLength(rendered, 'utf8');
  if (stageBytes > 8 * 1024 ** 2) throw Error('scoped note exceeds merge limit');
  return { stageBytes, stageSha256: createHash('sha256').update(rendered, 'utf8').digest('hex') };
}
