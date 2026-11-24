import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { isMcpExportOperation, presentExportToolResult } from './export-tool-result.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

export async function replayExportResult(initial) {
  if (initial.role !== 'mcp_export_result_replay' || initial.version !== 1 || Object.keys(initial).length !== 6 || !isMcpExportOperation(initial.operation) ||
      typeof initial.apps !== 'boolean' || typeof initial.isError !== 'boolean') {
    throw Error('invalid native export presentation');
  }
  const maximumBytes = 2 * 1024 * 1024;
  const receipt = await losslessJson.parse(decodePrivateBase64(initial.receipt, maximumBytes), { maximumBytes, yieldToHost });
  if (!receipt.ok) throw Error('invalid native export receipt');
  const result = await presentExportToolResult(initial.operation, receipt.value, {
    apps: initial.apps, isError: initial.isError, yieldToHost,
  });
  const digest = createHash('sha256');
  let resultBytes = 0;
  await losslessJson.writeCanonical(result, { async write(chunk) {
    resultBytes += chunk.length;
    if (resultBytes > maximumBytes) throw Error('native export result exceeds comparison limit');
    digest.update(chunk);
  } }, yieldToHost);
  return { resultBytes, resultSha256: digest.digest('hex') };
}
