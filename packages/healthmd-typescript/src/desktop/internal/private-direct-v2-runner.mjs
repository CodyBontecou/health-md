import { createHash } from 'node:crypto';
import { waitForActiveDirectSource } from '../../operations/direct-wake-window.js';
import { renderDirectPairingReceipt } from '../../operations/direct-pairing-receipt.js';
import { planAndroidV2Recovery } from '../../operations/android-v2-recovery.js';
import { receiveDirectV2TransferConnection } from '../../protocol/direct-v2-transfer-connection.js';

const maximumBytes = 2 * 1024 * 1024;
const maximumLineBytes = 4 * Math.ceil(maximumBytes / 3) + 256;
const failure = 'Private Direct v2 desktop runner unavailable.\n';

async function* readFrames(input) {
  const frame = Buffer.alloc(maximumLineBytes);
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let length = 0;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const nextLength = length + end - start;
      if (nextLength > maximumLineBytes) throw new Error('oversized native frame');
      chunk.copy(frame, length, start, end);
      length = nextLength;
      if (newline < 0) break;
      const value = JSON.parse(utf8.decode(frame.subarray(0, length)));
      length = 0;
      start = end + 1;
      yield value;
    }
  }
  if (length !== 0) throw new Error('incomplete native frame');
}

function decodeBytes(value) {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(maximumBytes / 3)) {
    throw new Error('invalid native bytes');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maximumBytes || bytes.toString('base64') !== value) {
    throw new Error('invalid native bytes');
  }
  return bytes;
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

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) {
    throw new Error('native permission boundary required');
  }
  const frames = readFrames(process.stdin);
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
      await writeFrame({ action: planAndroidV2Recovery(initial.recoveryState) });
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
