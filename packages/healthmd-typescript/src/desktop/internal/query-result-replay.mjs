import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { losslessJson } from '../../encoding/json.js';
import { directCatalog } from '../../generated/direct-catalog.js';
import { encodeMetricChartPng } from '../private-one-point-steps-png.js';
import { isQueryOperation } from '../query-discovery.js';
import { metricChartHeight, metricChartWidth, renderMetricChartRgba } from './metric-chart-raster.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { presentQueryToolResult } from './query-tool-result.js';

const maximumBytes = 2 * 1024 * 1024;
const extent = Object.freeze({ width: metricChartWidth, height: metricChartHeight });
const checksum = Object.freeze({ crc32 });

// The child receives only the native page or error, never the rendered blocks.
export async function replayQueryResult(frame) {
  if (frame.role !== 'mcp_query_result_replay' || frame.version !== 1 || Object.keys(frame).length !== 6 ||
      !isQueryOperation(frame.operation) || !directCatalog.some(tool => tool.name === frame.operation) ||
      typeof frame.apps !== 'boolean' || typeof frame.isError !== 'boolean') {
    throw Error('invalid native query presentation');
  }
  const page = await losslessJson.parse(decodePrivateBase64(frame.receipt, maximumBytes), { maximumBytes, yieldToHost });
  if (!page.ok) throw Error('invalid native query receipt');
  let pngBase64;
  if (frame.operation === 'healthmd_metric_chart' && !frame.apps && !frame.isError) {
    const raster = renderMetricChartRgba(page.value);
    if (raster !== undefined) pngBase64 = Buffer.from(encodeMetricChartPng(raster, extent, checksum)).toString('base64');
  }
  const result = await presentQueryToolResult(page.value, {
    apps: frame.apps, isError: frame.isError, pngBase64, yieldToHost,
  });
  const digest = createHash('sha256');
  let resultBytes = 0;
  await losslessJson.writeCanonical(result, { async write(chunk) {
    resultBytes += chunk.length;
    if (resultBytes > maximumBytes) throw Error('native query result exceeds comparison limit');
    digest.update(chunk);
  } }, yieldToHost);
  return { resultBytes, resultSha256: digest.digest('hex') };
}
