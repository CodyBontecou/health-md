import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { losslessJson } from '../../encoding/json.js';
import { encodeMetricChartPng } from '../private-one-point-steps-png.js';
import { isDirectQueryOperation } from '../query-discovery.js';
import { metricChartHeight, metricChartWidth, renderMetricChartRgba } from './metric-chart-raster.js';
import { field } from './mcp-tool-result.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { presentQueryToolResult, queryToolIsError } from './query-tool-result.js';

const maximumBytes = 2 * 1024 * 1024;
const extent = Object.freeze({ width: metricChartWidth, height: metricChartHeight });
const checksum = Object.freeze({ crc32 });

async function parseReceipt(bytes) {
  const page = await losslessJson.parse(bytes, { maximumBytes, yieldToHost });
  if (!page.ok) throw Error('invalid native query receipt');
  return page.value;
}

async function presentReceipt(operation, apps, isError, page) {
  let pngBase64;
  if (operation === 'healthmd_metric_chart' && !apps && !isError) {
    const raster = renderMetricChartRgba(page);
    if (raster !== undefined) pngBase64 = Buffer.from(encodeMetricChartPng(raster, extent, checksum)).toString('base64');
  }
  return presentQueryToolResult(page, { apps, isError, pngBase64, yieldToHost });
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
  const legacy = frame.version === 1 && Object.keys(frame).length === 6 && typeof frame.isError === 'boolean';
  const independent = frame.version === 2 && Object.keys(frame).length === 5 && !Object.hasOwn(frame, 'isError');
  if (frame.role !== 'mcp_query_result_replay' || (!legacy && !independent) ||
      !isDirectQueryOperation(frame.operation) || typeof frame.apps !== 'boolean') {
    throw Error('invalid native query presentation');
  }
  const page = await parseReceipt(decodePrivateBase64(frame.receipt, maximumBytes));
  const isError = legacy ? frame.isError : queryToolIsError(page);
  if (isError === undefined) return { requiresLegacyQueryVerdict: true };
  return digestResult(await presentReceipt(frame.operation, frame.apps, isError, page));
}

export async function compareNativeQueryResult(operation, apps, native, cancel) {
  try {
    const isError = field(native, 'isError');
    const content = field(native, 'content');
    const first = content?.kind === 'array' ? content.items[0] : undefined;
    const receipt = field(first, 'text');
    if (cancel.requested || isError?.kind !== 'boolean' || field(first, 'type')?.value !== 'text' ||
        receipt?.kind !== 'string') return 'unavailable';
    const page = await parseReceipt(Buffer.from(receipt.value));
    const candidate = await digestResult(await presentReceipt(operation, apps, queryToolIsError(page) ?? isError.value, page));
    const incumbent = await digestResult(native);
    if (cancel.requested) return 'unavailable';
    return candidate.resultBytes === incumbent.resultBytes && candidate.resultSha256 === incumbent.resultSha256
      ? 'match' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
