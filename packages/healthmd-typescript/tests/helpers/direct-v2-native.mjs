import { createHash } from 'node:crypto';
import { encodeDirectV2ExportRequest } from '../../dist/protocol/direct-v2-export-request.js';
import { canonicalizeDirectV2TransferAcknowledgement } from '../../dist/protocol/direct-v2-transfer-acknowledgement.js';

const transfer = process.argv[2] === 'transfer-acknowledgement';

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
  if (transfer) {
    process.stdout.write(await canonicalizeDirectV2TransferAcknowledgement(input, yieldToHost));
  } else {
    const { envelope, fingerprint } = await encodeDirectV2ExportRequest(
      input, async bytes => createHash('sha256').update(bytes).digest('hex'), yieldToHost,
    );
    process.stdout.write(JSON.stringify({ envelope_base64: Buffer.from(envelope).toString('base64'), fingerprint }));
  }
} catch {
  process.stderr.write(transfer ? 'Direct v2 transfer acknowledgement unavailable.\n' : 'Direct v2 export request unavailable.\n');
  process.exitCode = 2;
}
