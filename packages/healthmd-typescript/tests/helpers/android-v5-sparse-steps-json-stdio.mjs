import {
  AndroidV5SparseStepsJsonFailure,
  MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES,
  planAndroidV5SparseStepsJson,
} from '../../dist/operations/android-v5-sparse-steps-json-plan.js';
import { createShadowTestPorts } from './shadow-ports.mjs';

// Private test entry. No intrinsic file, destination, registry, or credential authority.
const host = createShadowTestPorts();
try {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > MAX_ANDROID_V5_SPARSE_STEPS_REQUEST_BYTES) {
      throw new AndroidV5SparseStepsJsonFailure('request_too_large');
    }
    chunks.push(chunk);
  }
  const computed = await planAndroidV5SparseStepsJson(Buffer.concat(chunks, length), host.ports.sha256);
  const [{ byte_count, sha256, ...fields }] = computed.plan.items;
  process.stdout.write(JSON.stringify({
    ...computed.plan,
    items: [{
      ...fields,
      content_base64: Buffer.from(computed.artifactBytes).toString('base64'),
      byte_count,
      sha256,
    }],
  }));
} catch (error) {
  const code = error instanceof AndroidV5SparseStepsJsonFailure ? error.code : 'host_unavailable';
  process.stdout.write(JSON.stringify({ ok: false, error: { code } }));
  process.exitCode = 1;
} finally {
  await host.dispose();
}
