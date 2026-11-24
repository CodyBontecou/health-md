import { setImmediate as yieldToHost } from 'node:timers/promises';
import { crc32 } from 'node:zlib';
import { losslessJson } from '../../encoding/json.js';
import { encodeMetricChartPng } from '../private-one-point-steps-png.js';
import { agentDataHttpBodyLimit } from './agent-data-http-policy.mjs';
import { metricChartHeight, metricChartWidth, renderMetricChartRgba } from './metric-chart-raster.js';
import { canonical, sameBytes } from './native-query.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { isMcpQueryReceipt, presentQueryToolResult } from './query-tool-result.js';

const checksum = Object.freeze({ crc32 });
const extent = Object.freeze({ width: metricChartWidth, height: metricChartHeight });
const field = (object, name) => object?.kind === 'object' ? object.entries.findLast(entry => entry.key === name)?.value : undefined;
const text = value => value?.kind === 'string' ? value.value : undefined;

/** Compare the entire independently presented result without publishing its content. */
export async function compareNativeMetricChart(result, cancel) {
  try {
    const isError = field(result, 'isError');
    if (isError?.kind !== 'boolean' || isError.value) return 'unavailable';
    const content = field(result, 'content');
    if (content?.kind !== 'array' || text(field(content.items[0], 'type')) !== 'text') return 'unavailable';
    const page = text(field(content.items[0], 'text'));
    if (page === undefined) return 'unavailable';
    const images = content.items.filter(block => text(field(block, 'type')) === 'image');
    if (images.length > 1 || images.length === 1 && text(field(images[0], 'mimeType')) !== 'image/png') return 'unavailable';
    const encodedImage = text(field(images[0], 'data'));
    const native = images.length === 1 ? decodePrivateBase64(encodedImage, agentDataHttpBodyLimit) : undefined;
    const receipt = await losslessJson.parse(Buffer.from(page), { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
    if (!receipt.ok || cancel.requested || !isMcpQueryReceipt(receipt.value)) return 'unavailable';

    const raster = renderMetricChartRgba(receipt.value);
    if ((raster === undefined) !== (native === undefined)) return 'mismatch';
    if (raster !== undefined && !native.equals(encodeMetricChartPng(raster, extent, checksum))) return 'mismatch';
    const presented = await presentQueryToolResult(receipt.value, {
      isError: false, apps: false, pngBase64: encodedImage, yieldToHost,
    });
    const candidate = await canonical(presented, yieldToHost);
    const incumbent = await canonical(result, yieldToHost);
    return cancel.requested ? 'unavailable' : sameBytes(candidate, incumbent) ? 'match' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
