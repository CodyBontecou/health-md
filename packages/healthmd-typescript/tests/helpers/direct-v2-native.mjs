import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { encodeDirectV2ExportRequest } from '../../dist/protocol/direct-v2-export-request.js';
import { canonicalizeDirectV2TransferAcknowledgement } from '../../dist/protocol/direct-v2-transfer-acknowledgement.js';
import { canonicalizeDirectV2SourceTransferControl } from '../../dist/protocol/direct-v2-transfer-source.js';
import { decodeDirectBinaryChunk, encodeDirectBinaryChunk } from '../../dist/protocol/direct-transfer-binary-frame.js';
import { createDirectV2PartitionReceiver } from '../../dist/protocol/direct-v2-partition-receiver.js';
import { createDirectV2CompletionReceiver } from '../../dist/protocol/direct-v2-completion-receiver.js';
import { receiveDirectV2TransferConnection } from '../../dist/protocol/direct-v2-transfer-connection.js';

const mode = process.argv[2];
const transfer = {
  'transfer-acknowledgement': canonicalizeDirectV2TransferAcknowledgement,
  'source-transfer': canonicalizeDirectV2SourceTransferControl,
};
const messages = {
  'export-request': 'Direct v2 export request unavailable.\n',
  'transfer-acknowledgement': 'Direct v2 transfer acknowledgement unavailable.\n',
  'source-transfer': 'Direct v2 source transfer control unavailable.\n',
  'binary-chunk': 'Direct binary transfer frame unavailable.\n',
  'partition-receiver': 'Direct v2 partition receiver unavailable.\n',
  'partition-bridge': 'Direct v2 partition bridge unavailable.\n',
  'completion-bridge': 'Direct v2 completion bridge unavailable.\n',
  'connection-bridge': 'Direct v2 connection bridge unavailable.\n',
};

const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
const yieldToHost = async () => {};

async function withNativeBridge(run) {
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  const timeout = setTimeout(() => {
    process.stderr.write(messages[mode]);
    process.exit(2);
  }, 10_000);
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  const receive = async () => {
    const next = await lines.next();
    if (next.done || next.value.length > 1024 * 1024) throw Error('missing native reply');
    return JSON.parse(next.value);
  };
  try {
    const input = await receive();
    const nativeCall = async (method, bytes) => {
      send({ method, bytes: Buffer.from(bytes).toString('base64') });
      const reply = await receive();
      if (reply.ok !== true) throw Error('native refusal');
      return reply;
    };
    send(await run(input, nativeCall));
  } finally {
    reader.close();
    clearTimeout(timeout);
  }
}

async function partitionBridge(input, nativeCall) {
  const receiver = createDirectV2PartitionReceiver({
    sha256, yieldToHost,
    async prepare(bytes) { return (await nativeCall('prepare', bytes)).disposition; },
    async append(bytes) { await nativeCall('append', bytes); },
    async commit(bytes) { await nativeCall('commit', bytes); },
  });
  const replies = [];
  const perform = async (method, encoded) => {
    const bytes = await receiver[method](Buffer.from(encoded, 'base64'));
    replies.push(Buffer.from(bytes).toString('base64'));
    return bytes;
  };
  let outcome;
  try {
    const disposition = JSON.parse(Buffer.from(await perform('open', input.open))).payload.disposition;
    if (disposition === 'needed') {
      await perform('chunk', input.chunk);
      await perform('complete', input.complete);
      outcome = 'committed';
    } else {
      outcome = 'already_committed';
    }
  } catch {
    outcome = 'refused';
  }
  return { outcome, replies };
}

async function completionBridge(input, nativeCall) {
  const receiver = await createDirectV2CompletionReceiver(Buffer.from(input.session, 'base64'), {
    yieldToHost,
    async finalize(bytes) { return Buffer.from((await nativeCall('finalize', bytes)).acknowledgement, 'base64'); },
    async confirm(bytes) { await nativeCall('confirm', bytes); },
  });
  let acknowledgement;
  try {
    acknowledgement = Buffer.from(await receiver.finalize(Buffer.from(input.finalize, 'base64'))).toString('base64');
    if (input.confirmation) {
      await receiver.confirm(Buffer.from(input.confirmation, 'base64'));
      return { outcome: 'confirmed', replies: [acknowledgement] };
    }
    receiver.close();
    return { outcome: 'finalized', replies: [acknowledgement] };
  } catch {
    return { outcome: 'refused', replies: acknowledgement ? [acknowledgement] : [] };
  }
}

async function connectionBridge(input, nativeCall) {
  const call = async (method, bytes) => { await nativeCall(method, bytes); };
  const outcome = await receiveDirectV2TransferConnection(Buffer.from(input.request, 'base64'), {
    yieldToHost, sha256,
    async receive() {
      const frame = await nativeCall('receive', new Uint8Array());
      if (frame.eof) return undefined;
      if (frame.kind === 'idle') return { kind: 'idle' };
      return { kind: frame.kind, bytes: Buffer.from(frame.bytes, 'base64') };
    },
    send: bytes => call('send', bytes),
    async cancellationRequested() {
      return (await nativeCall('cancellationRequested', new Uint8Array())).requested;
    },
    cancelAcknowledged: bytes => call('cancelAcknowledged', bytes),
    recordProgress: bytes => call('recordProgress', bytes),
    acceptExport: bytes => call('acceptExport', bytes),
    recordRejection: bytes => call('recordRejection', bytes),

    admitSession: bytes => call('admitSession', bytes),
    storeManifest: bytes => call('storeManifest', bytes),
    async prepare(bytes) { return (await nativeCall('prepare', bytes)).disposition; },
    append: bytes => call('append', bytes),
    commit: bytes => call('commit', bytes),
    async finalize(bytes) { return Buffer.from((await nativeCall('finalize', bytes)).acknowledgement, 'base64'); },
    confirm: bytes => call('confirm', bytes),
  });
  return { outcome, replies: [] };
}

async function partitionTranscript(input, sha256, yieldToHost) {
  const { open, chunk, complete, replay } = JSON.parse(input);
  const [openBytes, chunkBytes, completeBytes] = [open, chunk, complete].map(value => Buffer.from(value, 'base64'));
  let appended = false;
  const receiver = createDirectV2PartitionReceiver({
    sha256, yieldToHost,
    async prepare() { return replay ? 'already_committed' : 'needed'; },
    async append(bytes) {
      if (!Buffer.from(bytes).equals(chunkBytes)) throw Error('unexpected frame');
      appended = true;
    },
    async commit() {
      if (!appended) throw Error('missing staged frame');
    },
  });
  const replies = [await receiver.open(openBytes)];
  if (!replay) {
    replies.push(await receiver.chunk(chunkBytes), await receiver.complete(completeBytes));
  }
  return JSON.stringify(replies.map(bytes => Buffer.from(bytes).toString('base64')));
}

// Stdin is written by the native conformance test. Stdout is reserved for its exact result.
try {
  if (mode === 'partition-bridge') {
    await withNativeBridge(partitionBridge);
  } else if (mode === 'completion-bridge') {
    await withNativeBridge(completionBridge);
  } else if (mode === 'connection-bridge') {
    await withNativeBridge(connectionBridge);
  } else {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) throw Error('request too large');
      chunks.push(chunk);
    }
    const input = Buffer.concat(chunks, size);
    if (Object.hasOwn(transfer, mode)) {
      process.stdout.write(await transfer[mode](input, yieldToHost));
    } else if (mode === 'binary-chunk') {
      const chunk = await decodeDirectBinaryChunk(input, sha256);
      process.stdout.write(await encodeDirectBinaryChunk(chunk, sha256));
    } else if (mode === 'partition-receiver') {
      process.stdout.write(await partitionTranscript(input, sha256, yieldToHost));
    } else if (mode === 'export-request') {
      const { envelope, fingerprint } = await encodeDirectV2ExportRequest(input, sha256, yieldToHost);
      process.stdout.write(JSON.stringify({ envelope_base64: Buffer.from(envelope).toString('base64'), fingerprint }));
    } else {
      throw Error('unsupported mode');
    }
  }
} catch {
  process.stderr.write(Object.hasOwn(messages, mode) ? messages[mode] : 'Direct v2 conformance unavailable.\n');
  process.exitCode = 2;
}
