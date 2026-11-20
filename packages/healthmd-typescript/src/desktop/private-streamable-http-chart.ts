import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import { losslessJson } from '../encoding/json.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { canonical, dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import {
  assertPrivateMetricSeriesPage, privateMetricSeriesRequestScope,
} from './private-ios-v3-metric-series.js';

const chartArguments = '{"dates":{"range":{"end_date":"2026-03-16","start_date":"2026-03-15"},"type":"exact"},"metrics":{"metric_ids":["steps"],"type":"explicit"},"page":{"max_bytes":262144,"max_items":250},"sources":{"type":"all_available"}}';
export const privateChartRequestBody = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"healthmd_metric_chart","arguments":' +
  chartArguments + '}}';
const history = 'History: legacy/unassessed. Completed capture and empty results do not prove full history.';
const pngHeader = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 4, 176, 0, 0, 2, 163, 8, 6, 0, 0, 0]);
const pngEnd = new Uint8Array([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const tick = async (): Promise<void> => {};
const promiseThen = Promise.prototype.then;

export interface NativeValidatedPrivateChart {
  readonly schema: 'healthmd.native_validated_metric_chart_png';
  readonly schemaVersion: 1;
  readonly queryJsonUtf8: Uint8Array;
  readonly responseJsonUtf8: Uint8Array;
  readonly pngBytes: Uint8Array;
}

/** The retained native owner validates the page and renders and validates the PNG for that same page. */
export interface PrivateHttpChartBackend {
  queryAndRenderValidatedChart(queryJsonUtf8: Uint8Array): NativeValidatedPrivateChart;
}

function base64(bytes: Uint8Array): string {
  const padding = '='.repeat((3 - bytes.length % 3) % 3);
  return encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/') + padding;
}

export function bindPrivateHttpChartBackend(backend: PrivateHttpChartBackend) {
  const port = dataFields(backend, ['queryAndRenderValidatedChart']).queryAndRenderValidatedChart;
  if (!Object.isFrozen(backend) || typeof port !== 'function') {
    throw new Error('Private HTTP chart backend unavailable.');
  }
  return async (): Promise<string | undefined> => {
    try {
      const built = await losslessJson.parse(encodeUtf8(chartArguments)!, { maximumBytes: 512, yieldToHost: tick });
      if (!built.ok) return undefined;
      const query = await canonical(privateMetricSeriesRequestScope(built.value));
      const raw: unknown = Reflect.apply(port, backend, [ownedBytes(query, 512)]);
      if (raw !== null && typeof raw === 'object' && Object.getPrototypeOf(raw) === Promise.prototype &&
          !Object.hasOwn(raw, 'constructor')) {
        Reflect.apply(promiseThen, raw, [() => undefined, () => undefined]);
        return undefined;
      }
      const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8', 'pngBytes']);
      if (reply.schema !== 'healthmd.native_validated_metric_chart_png' || reply.schemaVersion !== 1 ||
          !sameBytes(ownedBytes(reply.queryJsonUtf8, 512), query)) return undefined;
      const pageBytes = ownedBytes(reply.responseJsonUtf8, 4096);
      const png = ownedBytes(reply.pngBytes, 65_536);
      if (png.length < 45 || !sameBytes(png.subarray(0, pngHeader.length), pngHeader) ||
          !sameBytes(png.subarray(png.length - pngEnd.length), pngEnd)) return undefined;
      const page = await losslessJson.parse(pageBytes, { maximumBytes: 4096, yieldToHost: tick });
      if (!page.ok || !sameBytes(pageBytes, await canonical(page.value))) return undefined;
      assertPrivateMetricSeriesPage(page.value);
      const text = decodeUtf8(pageBytes);
      if (text === undefined) return undefined;
      return JSON.stringify({ id: 2, jsonrpc: '2.0', result: {
        content: [{ text, type: 'text' }, { data: base64(png), mimeType: 'image/png', type: 'image' },
          { text: history, type: 'text' }],
        isError: false,
      } });
    } catch {
      return undefined;
    }
  };
}
