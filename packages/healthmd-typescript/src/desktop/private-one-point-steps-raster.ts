import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { JsonValue } from '../encoding/types.js';
import { canonical, ownedBytes, sameBytes } from './internal/native-query.js';
import { renderMetricChartRgba } from './internal/metric-chart-raster.js';
import { assertPrivateMetricSeriesPage } from './private-ios-v3-metric-series.js';

function member(value: JsonValue | undefined, name: string): JsonValue | undefined {
  return value?.kind === 'object' ? value.entries.find(entry => entry.key === name)?.value : undefined;
}

async function readPage(input: Uint8Array): Promise<JsonValue> {
  const bytes = ownedBytes(input, 4096);
  const page = await losslessJson.parse(bytes, { maximumBytes: 4096, yieldToHost: async () => {} });
  if (!page.ok || !sameBytes(bytes, await canonical(page.value))) {
    throw new Error('Private one-point steps raster unavailable.');
  }
  assertPrivateMetricSeriesPage(page.value);
  const items = member(page.value, 'items');
  const metric = member(items?.kind === 'array' ? items.items[0] : undefined, 'metric');
  const date = member(metric, 'owner_date');
  const amount = member(member(metric, 'value'), 'value');
  const count = amount?.kind === 'number' ? exactScalars.parseI64(amount.lexeme) : undefined;
  // This scope includes only positive counts with integer-form native labels at both endpoints.
  if (date?.kind !== 'string' || count === undefined || count < 10_000n || count > 99_999n) {
    throw new Error('Private one-point steps raster unavailable.');
  }
  return page.value;
}

/** Draw only the closed one-point native steps chart as unencoded, row-major RGBA. */
export async function renderPrivateOnePointStepsRgba(input: Uint8Array): Promise<Uint8Array> {
  const rendered = renderMetricChartRgba(await readPage(input));
  if (rendered === undefined) throw new Error('Private one-point steps raster unavailable.');
  return rendered;
}
