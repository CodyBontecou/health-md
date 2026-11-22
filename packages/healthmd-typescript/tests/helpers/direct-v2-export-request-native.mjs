import { createHash } from 'node:crypto';
import { encodeDirectV2ExportRequest } from '../../dist/protocol/direct-v2-export-request.js';

// Stdin is written by the native conformance test. Stdout is reserved for its exact result.
try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw Error('request too large');
    chunks.push(chunk);
  }
  const { envelope, fingerprint } = await encodeDirectV2ExportRequest(
    Buffer.concat(chunks, size),
    async bytes => createHash('sha256').update(bytes).digest('hex'),
    async () => {},
  );
  process.stdout.write(JSON.stringify({ envelope_base64: Buffer.from(envelope).toString('base64'), fingerprint }));
} catch {
  process.stderr.write('Direct v2 export request unavailable.\n');
  process.exitCode = 2;
}
