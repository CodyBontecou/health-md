import { setImmediate as yieldToHost } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { losslessJson } from '../../encoding/json.js';
import { encodeMetricChartPng } from '../private-one-point-steps-png.js';
import { agentDataHttpBodyLimit } from './agent-data-http-policy.mjs';
import { metricChartHeight, metricChartWidth, renderMetricChartRgba } from './metric-chart-raster.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

const checksum = Object.freeze({ crc32 });
const extent = Object.freeze({ width: metricChartWidth, height: metricChartHeight });
const field = (object, name) => object?.kind === 'object' ? object.entries.findLast(entry => entry.key === name)?.value : undefined;
const text = value => value?.kind === 'string' ? value.value : undefined;

/** Compare the independently rendered PNG without changing or publishing any content. */
export async function compareNativeMetricChart(result, cancel) {
  try {
    const content = field(result, 'content');
    if (content?.kind !== 'array' || text(field(content.items[0], 'type')) !== 'text') return 'unavailable';
    const page = text(field(content.items[0], 'text'));
    if (page === undefined) return 'unavailable';
    const images = content.items.filter(block => text(field(block, 'type')) === 'image');
    if (images.length > 1 || images.length === 1 && text(field(images[0], 'mimeType')) !== 'image/png') return 'unavailable';
    const native = images.length === 1
      ? decodePrivateBase64(text(field(images[0], 'data')), agentDataHttpBodyLimit) : undefined;
    const receipt = await losslessJson.parse(Buffer.from(page), { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
    if (!receipt.ok || cancel.requested) return 'unavailable';
    const schema = text(field(receipt.value, 'schema'));
    if (schema !== 'healthmd.query_response' && schema !== 'healthmd.mcp_query_pages') return 'unavailable';

    const raster = renderMetricChartRgba(receipt.value);
    if (raster === undefined) return native === undefined ? 'match' : 'mismatch';
    if (native === undefined) return 'mismatch';
    const candidate = encodeMetricChartPng(raster, extent, checksum);
    return native.equals(candidate) ? 'match' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
