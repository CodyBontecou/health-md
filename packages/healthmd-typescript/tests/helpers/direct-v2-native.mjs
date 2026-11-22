import { createHash } from 'node:crypto';
import { encodeDirectV2ExportRequest } from '../../dist/protocol/direct-v2-export-request.js';
import { canonicalizeDirectV2TransferAcknowledgement } from '../../dist/protocol/direct-v2-transfer-acknowledgement.js';
import { canonicalizeDirectV2SourceTransferControl } from '../../dist/protocol/direct-v2-transfer-source.js';
import { decodeDirectBinaryChunk, encodeDirectBinaryChunk } from '../../dist/protocol/direct-transfer-binary-frame.js';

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
};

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
