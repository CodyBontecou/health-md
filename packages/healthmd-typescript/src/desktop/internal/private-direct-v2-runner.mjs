import { createHash } from 'node:crypto';
import { verifyAndroidRawSnapshotV1Json, verifyAndroidRawSnapshotV1Ndjson } from '../../operations/android-raw-snapshot-v1-integrity.js';
import { waitForActiveDirectSource } from '../../operations/direct-wake-window.js';
import { renderDirectPairingReceipt } from '../../operations/direct-pairing-receipt.js';
import { planDirectRecovery } from '../../operations/direct-recovery.js';
import { receiveDirectV2TransferConnection } from '../../protocol/direct-v2-transfer-connection.js';
import { decodePrivateBase64, readPrivateJsonFrames } from './private-json-frames.mjs';

const maximumBytes = 2 * 1024 * 1024;
const maximumLineBytes = 4 * Math.ceil(maximumBytes / 3) + 256;
const failure = 'Private Direct v2 desktop runner unavailable.\n';

function decodeBytes(value) {
  return decodePrivateBase64(value, maximumBytes);
}

function writeFrame(value) {
  const frame = JSON.stringify(value) + '\n';
  return new Promise((resolve, reject) => {
    process.stdout.write(frame, error => error ? reject(error) : resolve());
  });
}

async function runWake(wake, receive) {
  if (!wake || !['ios', 'android', 'unknown'].includes(wake.platform) ||
      typeof wake.requestWake !== 'boolean' || !Number.isSafeInteger(wake.timeoutSeconds) ||
      wake.timeoutSeconds < 1 || wake.timeoutSeconds > 3600 || Object.keys(wake).length !== 3) {
    throw new Error('invalid native wake request');
  }
  const call = async (method, fields = {}) => {
    await writeFrame({ method, ...fields });
    return (await receive()).value;
  };
  const result = await waitForActiveDirectSource(wake.timeoutSeconds, wake.requestWake, {
    async open() {
      return {
        platform: wake.platform,
        async readiness(timeoutMillis) {
          const kind = await call('readiness', { timeoutMillis });
          if (!['ready', 'unreachable', 'inactive', 'attempt_timed_out'].includes(kind)) {
            throw new Error('invalid native readiness');
          }
          return { kind };
        },
        async requestEnrolledWake() {
          const value = await call('requestWake');
          if (value !== 'attempted' && value !== 'skipped') throw new Error('invalid wake result');
          return value;
        },
        close() {},
      };
    },
    async monotonicMillis() {
      const value = await call('clock');
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid native clock');
      return value;
    },
    async cancelled() {
      const value = await call('cancelled');
      if (typeof value !== 'boolean') throw new Error('invalid native cancellation status');
      return value;
    },
    async waitUntil(millis) {
      const value = await call('waitUntil', { millis });
      if (value !== 'elapsed') throw new Error('invalid native wait result');
      return value;
    },
    async progress(event) { await call('progress', event); },
  });
  await writeFrame({ outcome: result.kind });
}

function rawSnapshotBinding(frame) {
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
  const date = new Intl.DateTimeFormat('en-US-u-ca-iso8601-nu-latn', {
    timeZone: frame.timeZoneId, year: 'numeric', month: '2-digit', day: '2-digit', era: 'short',
  });
  return {
    ...frame,
    calendarDateAtSecond(second) {
      const timestamp = Number(second) * 1000;
      if (Math.abs(timestamp) > 8_640_000_000_000_000) return undefined;
      const parts = new Map(date.formatToParts(timestamp).map(part => [part.type, part.value]));
      const yearOfEra = Number(parts.get('year'));
      const year = parts.get('era') === 'BC' ? 1 - yearOfEra : yearOfEra;
      const yearText = year < 0 ? '-' + String(-year).padStart(4, '0')
        : (year > 9999 ? '+' : '') + String(year).padStart(4, '0');
      return `${yearText}-${parts.get('month')}-${parts.get('day')}`;
    },
  };
}

async function verifyRawSnapshot(request, receive) {
  const maximumLineOrDocumentBytes = 64 * 1024 * 1024;
  if (!request || Object.keys(request).length !== (Object.hasOwn(request, 'binding') ? 4 : 3) ||
      !['JSON', 'NDJSON'].includes(request.format) ||
      typeof request.sha256 !== 'string' || request.sha256.length !== 64 || !/^[0-9a-f]+$/u.test(request.sha256) ||
      !Number.isSafeInteger(request.byteCount) || request.byteCount < 1 || request.byteCount > maximumLineOrDocumentBytes) {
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
  const binding = Object.hasOwn(request, 'binding') ? rawSnapshotBinding(request.binding) : undefined;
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
  const result = await verify(chunks(), sha256, {
    maximumBytes: maximumLineOrDocumentBytes, async yieldToHost() {},
  }, request.sha256, binding);
  await writeFrame({ rawSnapshot: result });
}

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) {
    throw new Error('native permission boundary required');
  }
  const frames = readPrivateJsonFrames(process.stdin, maximumLineBytes);
  const receive = async () => {
    const next = await frames.next();
    if (next.done || !next.value || typeof next.value !== 'object' || Array.isArray(next.value)) {
      throw new Error('missing native frame');
    }
    return next.value;
  };
  const call = async (method, bytes = new Uint8Array()) => {
    if (bytes.length > maximumBytes) throw new Error('oversized outbound frame');
    await writeFrame({ method, bytes: Buffer.from(bytes).toString('base64') });
    const reply = await receive();
    if (reply.ok !== true) throw new Error('native operation refused');
    return reply;
  };

  try {
    const probe = await receive();
    if (Object.keys(probe).length !== 1 || probe.probe !== 1) {
      throw new Error('unsupported native startup probe');
    }
    createHash('sha256').digest();
    await writeFrame({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
    const initial = await receive();
    if (Object.keys(initial).length !== 2 || initial.version !== 1) {
      throw new Error('unsupported native runner request');
    }
    if (Object.hasOwn(initial, 'wake')) {
      await runWake(initial.wake, receive);
      return;
    }
    if (Object.hasOwn(initial, 'pairing')) {
      await writeFrame({ receipt: renderDirectPairingReceipt(initial.pairing) });
      return;
    }
    if (Object.hasOwn(initial, 'recoveryState')) {
      await writeFrame({ action: planDirectRecovery(initial.recoveryState) });
      return;
    }
    if (Object.hasOwn(initial, 'rawSnapshot')) {
      await verifyRawSnapshot(initial.rawSnapshot, receive);
      return;
    }
    const outcome = await receiveDirectV2TransferConnection(decodeBytes(initial.request), {
      yieldToHost: async () => {},
      sha256: async bytes => createHash('sha256').update(bytes).digest('hex'),
      async receive() {
        const reply = await call('receive');
        if (reply.eof === true) return undefined;
        if (reply.kind === 'idle') return { kind: 'idle' };
        if (reply.kind !== 'control' && reply.kind !== 'chunk') throw new Error('invalid native frame kind');
        return { kind: reply.kind, bytes: decodeBytes(reply.bytes) };
      },
      async cancellationRequested() {
        const { requested } = await call('cancellationRequested');
        if (typeof requested !== 'boolean') throw new Error('invalid native cancellation status');
        return requested;
      },
      async prepare(bytes) {
        const { disposition } = await call('prepare', bytes);
        if (disposition !== 'needed' && disposition !== 'already_committed') {
          throw new Error('invalid native disposition');
        }
        return disposition;
      },
      async finalize(bytes) {
        return decodeBytes((await call('finalize', bytes)).acknowledgement);
      },
      async send(bytes) { await call('send', bytes); },
      async cancelAcknowledged(bytes) { await call('cancelAcknowledged', bytes); },
      async recordProgress(bytes) { await call('recordProgress', bytes); },
      async acceptExport(bytes) { await call('acceptExport', bytes); },
      async recordRejection(bytes) { await call('recordRejection', bytes); },
      async admitSession(bytes) { await call('admitSession', bytes); },
      async storeManifest(bytes) { await call('storeManifest', bytes); },
      async append(bytes) { await call('append', bytes); },
      async commit(bytes) { await call('commit', bytes); },
      async confirm(bytes) { await call('confirm', bytes); },
    });
    await writeFrame({ outcome });
  } finally {
    await frames.return();
  }
}

try {
  await run();
} catch {
  process.stderr.write(failure);
  process.exitCode = 2;
}
