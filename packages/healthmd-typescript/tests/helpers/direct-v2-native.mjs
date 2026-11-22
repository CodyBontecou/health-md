import { createHash } from 'node:crypto';
import { encodeDirectV2ExportRequest } from '../../dist/protocol/direct-v2-export-request.js';
import { canonicalizeDirectV2TransferAcknowledgement } from '../../dist/protocol/direct-v2-transfer-acknowledgement.js';
import { canonicalizeDirectV2SourceTransferControl } from '../../dist/protocol/direct-v2-transfer-source.js';
import { decodeDirectBinaryChunk, encodeDirectBinaryChunk } from '../../dist/protocol/direct-transfer-binary-frame.js';
import { createDirectV2PartitionReceiver } from '../../dist/protocol/direct-v2-partition-receiver.js';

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
};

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
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw Error('request too large');
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks, size);
  const yieldToHost = async () => {};
  const sha256 = async bytes => createHash('sha256').update(bytes).digest('hex');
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
} catch {
  process.stderr.write(Object.hasOwn(messages, mode) ? messages[mode] : 'Direct v2 conformance unavailable.\n');
  process.exitCode = 2;
}
