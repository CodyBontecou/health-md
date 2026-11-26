import { createHash } from 'node:crypto';
import { verifyAndroidRawSnapshotV1Json, verifyAndroidRawSnapshotV1Ndjson } from '../../operations/android-raw-snapshot-v1-integrity.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

async function rawSnapshotBinding(frame) {
  if (!frame || typeof frame !== 'object' || Object.keys(frame).length !== 9 ||
      !['ALL_AUTHORIZED_SUPPORTED_DATA', 'SELECTED_RECORD_TYPES'].includes(frame.scope) ||
      !['COMPLETE', 'PARTIAL'].includes(frame.snapshotStatus) || typeof frame.includeExerciseRoutes !== 'boolean' ||
      !Array.isArray(frame.selectedMetricIds) ||
      frame.selectedMetricIds.some(metric => typeof metric !== 'string') ||
      typeof frame.providerId !== 'string' || typeof frame.timeZoneId !== 'string' ||
      typeof frame.logicalSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(frame.logicalSha256) ||
      typeof frame.startDate !== 'string' || typeof frame.endDate !== 'string') {
    throw new Error('invalid raw verification binding');
  }
  const { desktopCalendarDateAtSecond } = await import('./desktop-calendar-zone.js');
  return { ...frame, calendarDateAtSecond: desktopCalendarDateAtSecond };
}

export async function verifyRawSnapshot(request, receive) {
  const maximumLineOrDocumentBytes = 64 * 1024 * 1024;
  const bound = request && Object.hasOwn(request, 'binding');
  const maximumSnapshotBytes = bound && request.format === 'NDJSON'
    ? 64 * 1024 * 1024 * 1024 : maximumLineOrDocumentBytes;
  if (!request || Object.keys(request).length !== (bound ? 4 : 3) ||
      !['JSON', 'NDJSON'].includes(request.format) ||
      typeof request.sha256 !== 'string' || request.sha256.length !== 64 || !/^[0-9a-f]+$/u.test(request.sha256) ||
      !Number.isSafeInteger(request.byteCount) || request.byteCount < 1 || request.byteCount > maximumSnapshotBytes) {
    throw new Error('invalid raw verification request');
  }
  async function* chunks() {
    let count = 0;
    for (;;) {
      const frame = await receive();
      if (Object.keys(frame).length !== 1) throw new Error('invalid raw verification frame');
      if (frame.end === true && count === request.byteCount) return;
      const chunk = decodePrivateBase64(frame.chunk, 65_536);
      count += chunk.length;
      if (chunk.length === 0 || count > request.byteCount) throw new Error('invalid raw verification frame');
      yield chunk;
    }
  }
  const binding = bound ? await rawSnapshotBinding(request.binding) : undefined;
  const hashes = new Map();
  const sha256 = {
    async create() {
      const handle = Symbol();
      hashes.set(handle, createHash('sha256'));
      return handle;
    },
    async update(handle, bytes) { hashes.get(handle).update(bytes); },
    async finish(handle) {
      const hash = hashes.get(handle);
      hashes.delete(handle);
      return hash.digest('hex');
    },
    async discard(handle) { hashes.delete(handle); },
  };
  const verify = request.format === 'JSON' ? verifyAndroidRawSnapshotV1Json : verifyAndroidRawSnapshotV1Ndjson;
  return verify(chunks(), sha256, {
    maximumBytes: maximumLineOrDocumentBytes, async yieldToHost() {},
  }, request.sha256, binding);
}
