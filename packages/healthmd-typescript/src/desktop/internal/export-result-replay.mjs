import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { exportToolIsError, isMcpExportOperation, presentExportToolResult } from './export-tool-result.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

export async function replayExportResult(initial) {
  const keys = Object.keys(initial).length;
  const legacy = initial.version === 1 && keys === 6 && typeof initial.isError === 'boolean';
  const independent = initial.version === 2 && keys === 5 && !Object.hasOwn(initial, 'isError');
  if (initial.role !== 'mcp_export_result_replay' || (!legacy && !independent) ||
      !isMcpExportOperation(initial.operation) || typeof initial.apps !== 'boolean') {
    throw Error('invalid native export presentation');
  }
  const maximumBytes = 2 * 1024 * 1024;
  const receipt = await losslessJson.parse(decodePrivateBase64(initial.receipt, maximumBytes), { maximumBytes, yieldToHost });
  if (!receipt.ok) throw Error('invalid native export receipt');
  const result = await presentExportToolResult(initial.operation, receipt.value, {
    apps: initial.apps, isError: legacy ? initial.isError : exportToolIsError(initial.operation, receipt.value), yieldToHost,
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
