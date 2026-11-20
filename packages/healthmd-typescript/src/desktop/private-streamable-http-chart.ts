import { encodeBase64UrlNoPad } from '../encoding/base64-url.js';
import { losslessJson } from '../encoding/json.js';
import { decodeUtf8, encodeUtf8 } from '../encoding/utf8.js';
import { canonical, dataFields, ownedBytes, sameBytes } from './internal/native-query.js';
import { encodePrivateOnePointStepsPng } from './private-one-point-steps-png.js';
import { renderPrivateOnePointStepsRgba } from './private-one-point-steps-raster.js';
import {
  assertPrivateMetricSeriesPage, privateMetricSeriesRequestScope,
} from './private-ios-v3-metric-series.js';

const chartArguments = '{"dates":{"range":{"end_date":"2026-03-16","start_date":"2026-03-15"},"type":"exact"},"metrics":{"metric_ids":["steps"],"type":"explicit"},"page":{"max_bytes":262144,"max_items":250},"sources":{"type":"all_available"}}';
export const privateChartRequestBody = '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"healthmd_metric_chart","arguments":' +
  chartArguments + '}}';
export const privateAppsChartRequestBody = '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"healthmd_metric_chart","arguments":' +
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

export interface NativeValidatedPrivateChartPage {
  readonly schema: 'healthmd.native_validated_query_page';
  readonly schemaVersion: 1;
  readonly queryJsonUtf8: Uint8Array;
  readonly responseJsonUtf8: Uint8Array;
}

export interface PrivateHttpChartPageBackend {
  queryValidatedPage(queryJsonUtf8: Uint8Array): NativeValidatedPrivateChartPage;
}

export interface PrivateHttpChartChecksum {
  crc32(bytes: Uint8Array): number;
}

function base64(bytes: Uint8Array): string {
  const padding = '='.repeat((3 - bytes.length % 3) % 3);
  return encodeBase64UrlNoPad(bytes).replaceAll('-', '+').replaceAll('_', '/') + padding;
}

const replyFields = ['schema', 'schemaVersion', 'queryJsonUtf8', 'responseJsonUtf8'];

export function bindPrivateHttpChartBackend(backend: PrivateHttpChartBackend) {
  const port = dataFields(backend, ['queryAndRenderValidatedChart']).queryAndRenderValidatedChart;
  if (!Object.isFrozen(backend) || typeof port !== 'function') {
    throw new Error('Private HTTP chart backend unavailable.');
  }
  return bindChart('healthmd.native_validated_metric_chart_png', query => Reflect.apply(port, backend, [query]));
}

export function bindPrivateHttpRasterChartBackend(
  backend: PrivateHttpChartPageBackend,
  checksum: PrivateHttpChartChecksum,
) {
  return bindPrivateHttpChartPageBackend(backend, async page => {
    const rgba = await renderPrivateOnePointStepsRgba(page);
    return encodePrivateOnePointStepsPng(rgba, { width: 1200, height: 675 }, checksum);
  });
}

export function bindPrivateHttpAppsChartBackend(backend: PrivateHttpChartPageBackend) {
  return bindPrivateHttpChartPageBackend(backend);
}

function bindPrivateHttpChartPageBackend(
  backend: PrivateHttpChartPageBackend,
  render?: (page: Uint8Array) => Promise<Uint8Array>,
) {
  const port = dataFields(backend, ['queryValidatedPage']).queryValidatedPage;
  if (!Object.isFrozen(backend) || typeof port !== 'function') {
    throw new Error('Private HTTP chart query backend unavailable.');
  }
  return bindChart('healthmd.native_validated_query_page', query => Reflect.apply(port, backend, [query]), render);
}

function pngPayload(value: unknown): Uint8Array | undefined {
  const png = ownedBytes(value, 65_536);
  if (png.length < 45 || !sameBytes(png.subarray(0, pngHeader.length), pngHeader) ||
      !sameBytes(png.subarray(png.length - pngEnd.length), pngEnd)) return undefined;
  return png;
}

function bindChart(
  schema: NativeValidatedPrivateChart['schema'] | NativeValidatedPrivateChartPage['schema'],
  read: (query: Uint8Array) => unknown,
  render?: (page: Uint8Array) => Promise<Uint8Array>,
) {
  const retained = schema === 'healthmd.native_validated_metric_chart_png';
  const expectedFields = retained ? [...replyFields, 'pngBytes'] : replyFields;
  return async (): Promise<string | undefined> => {
    try {
      const built = await losslessJson.parse(encodeUtf8(chartArguments)!, { maximumBytes: 512, yieldToHost: tick });
      if (!built.ok) return undefined;
      const query = await canonical(privateMetricSeriesRequestScope(built.value));
      const raw = read(ownedBytes(query, 512));
      if (raw !== null && typeof raw === 'object' && Object.getPrototypeOf(raw) === Promise.prototype &&
          !Object.hasOwn(raw, 'constructor')) {
        Reflect.apply(promiseThen, raw, [() => undefined, () => undefined]);
        return undefined;
      }
      const reply = dataFields(raw, expectedFields);
      if (reply.schema !== schema || reply.schemaVersion !== 1 ||
          !sameBytes(ownedBytes(reply.queryJsonUtf8, 512), query)) return undefined;
      const pageBytes = ownedBytes(reply.responseJsonUtf8, 4096);
      // Preserve native byte custody before the first await on the retained renderer path.
      const nativePng = retained ? pngPayload(reply.pngBytes) : undefined;
      if (retained && !nativePng) return undefined;
      const page = await losslessJson.parse(pageBytes, { maximumBytes: 4096, yieldToHost: tick });
      if (!page.ok || !sameBytes(pageBytes, await canonical(page.value))) return undefined;
      assertPrivateMetricSeriesPage(page.value);
      const text = decodeUtf8(pageBytes);
      if (text === undefined) return undefined;
      if (!retained && render === undefined) {
        const content = JSON.stringify([{ text, type: 'text' }, { text: history, type: 'text' }]);
        // The validated canonical page supplies exact numeric lexemes to the JSON envelope.
        return `{"id":3,"jsonrpc":"2.0","result":{"content":${content},"isError":false,"structuredContent":${text}}}`;
      }
      const png = nativePng ?? (render ? pngPayload(await render(pageBytes)) : undefined);
      if (png === undefined) return undefined;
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
