import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { losslessJson } from '../../encoding/json.js';
import { directCatalog } from '../../generated/direct-catalog.js';
import { encodeMetricChartPng } from '../private-one-point-steps-png.js';
import { isQueryOperation } from '../query-discovery.js';
import { metricChartHeight, metricChartWidth, renderMetricChartRgba } from './metric-chart-raster.js';
import { field } from './mcp-tool-result.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { presentQueryToolResult } from './query-tool-result.js';

const maximumBytes = 2 * 1024 * 1024;
const extent = Object.freeze({ width: metricChartWidth, height: metricChartHeight });
const checksum = Object.freeze({ crc32 });

export function isDirectQueryOperation(operation) {
  return isQueryOperation(operation) && directCatalog.some(tool => tool.name === operation);
}

async function presentReceipt(operation, apps, isError, bytes) {
  const page = await losslessJson.parse(bytes, { maximumBytes, yieldToHost });
  if (!page.ok) throw Error('invalid native query receipt');
  let pngBase64;
  if (operation === 'healthmd_metric_chart' && !apps && !isError) {
    const raster = renderMetricChartRgba(page.value);
    if (raster !== undefined) pngBase64 = Buffer.from(encodeMetricChartPng(raster, extent, checksum)).toString('base64');
  }
  return presentQueryToolResult(page.value, { apps, isError, pngBase64, yieldToHost });
}

async function digestResult(result) {
  const digest = createHash('sha256');
  let resultBytes = 0;
  await losslessJson.writeCanonical(result, { async write(chunk) {
    resultBytes += chunk.length;
    if (resultBytes > maximumBytes) throw Error('native query result exceeds comparison limit');
    digest.update(chunk);
  } }, yieldToHost);
  return { resultBytes, resultSha256: digest.digest('hex') };
}

// The stdio child receives only the native page or error.
export async function replayQueryResult(frame) {
  if (frame.role !== 'mcp_query_result_replay' || frame.version !== 1 || Object.keys(frame).length !== 6 ||
      !isDirectQueryOperation(frame.operation) || typeof frame.apps !== 'boolean' || typeof frame.isError !== 'boolean') {
    throw Error('invalid native query presentation');
  }
  return digestResult(await presentReceipt(frame.operation, frame.apps, frame.isError,
    decodePrivateBase64(frame.receipt, maximumBytes)));
}

export async function compareNativeQueryResult(operation, apps, native, cancel) {
  try {
    const isError = field(native, 'isError');
    const content = field(native, 'content');
    const first = content?.kind === 'array' ? content.items[0] : undefined;
    const receipt = field(first, 'text');
    if (cancel.requested || isError?.kind !== 'boolean' || field(first, 'type')?.value !== 'text' ||
        receipt?.kind !== 'string') return 'unavailable';
    const candidate = await digestResult(await presentReceipt(operation, apps, isError.value, Buffer.from(receipt.value)));
    const incumbent = await digestResult(native);
    if (cancel.requested) return 'unavailable';
    return candidate.resultBytes === incumbent.resultBytes && candidate.resultSha256 === incumbent.resultSha256
      ? 'match' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
