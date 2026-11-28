import { decodeUtf8 } from '../../encoding/utf8.js';
import { renderPathCollisionKey } from '../../render/unicode.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';
import { planAppleV11SleepRangeCombined } from '../apple-v11-sleep-range-json-plan.js';
import { maximumAppleV11DailyJsonBytes, planAppleV11DailyJson } from './apple-v11-daily-json-plan.js';

type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;
type Owner = { owner_date: string };
type DailyScope = {
  interface_version: number;
  registry_sha256: string;
  calendar_timezone: string;
  presentation?: { formats: string[] };
  days: Owner[];
};
type RangeScope = {
  registry_sha256: string;
  calendar_timezone: string;
  base_directory: string;
  output?: { formats: string[] };
  source_days: Owner[];
};

const allFormats = ['csv', 'json', 'markdown', 'obsidian_bases'];

/**
 * Plan daily companions and a range from two projections of the same captured
 * Apple v11 operation. Native code owns those projections and the destination.
 */
export async function planAppleV11Mixed(
  dailyInput: Uint8Array, rangeInput: Uint8Array, sha256: Sha256, cancellation: CancellationProbe,
): ReturnType<typeof planAppleV11DailyJson> {
  if (cancellation.isCancelled()) throw Error('cancelled');
  if (dailyInput.byteLength > maximumAppleV11DailyJsonBytes || rangeInput.byteLength > 256 * 1024) {
    throw Error('invalid_mixed_plan');
  }
  const dailySnapshot = new Uint8Array(dailyInput);
  const rangeSnapshot = new Uint8Array(rangeInput);
  const daily = await planAppleV11DailyJson(dailySnapshot, sha256, cancellation);
  const range = await planAppleV11SleepRangeCombined(rangeSnapshot, sha256, cancellation);
  if (cancellation.isCancelled()) throw Error('cancelled');

  const { items: dailyItems, total_byte_count: dailyBytes, ...header } = daily.plan;
  const { items: rangeItems, total_byte_count: rangeBytes } = range.plan;
  // Both owning parsers have already validated the wire bytes losslessly. Use
  // the native JSON decoder here only for the shared string and date fields.
  const dayScope: DailyScope = JSON.parse(decodeUtf8(dailySnapshot)!);
  const rangeScope: RangeScope = JSON.parse(decodeUtf8(rangeSnapshot)!);
  const rangeDates = new Set(rangeScope.source_days.map(day => day.owner_date));
  const formats = rangeScope.output?.formats.slice().sort() ?? allFormats;
  const dailyFormats = dayScope.presentation?.formats.slice().sort();
  const base = rangeScope.base_directory ? rangeScope.base_directory + '/' : '';
  if (header.profile !== range.plan.profile || header.request_id !== range.plan.request_id ||
      header.session_id !== range.plan.session_id || header.artifact_plan_version !== range.plan.artifact_plan_version ||
      dayScope.interface_version !== 2 || dayScope.registry_sha256 !== rangeScope.registry_sha256 ||
      dayScope.calendar_timezone !== rangeScope.calendar_timezone ||
      !dailyFormats || dailyFormats.length !== formats.length || dailyFormats.some((format, index) => format !== formats[index]) ||
      dayScope.days.some(day => !rangeDates.has(day.owner_date)) ||
      dailyItems.length === 0 || rangeItems.length !== formats.length ||
      dailyItems.some(item => !item.relative_path.startsWith(base)) ||
      dailyItems.some((item, index) => item.media_type !== rangeItems[index % rangeItems.length]!.media_type)) {
    throw Error('invalid_mixed_plan');
  }

  // Rust's builder checks paths across daily and range artifacts together.
  const items = [...dailyItems, ...rangeItems];
  const paths = new Set<string>();
  for (const item of items) {
    const key = renderPathCollisionKey(item.relative_path);
    if (key === undefined || paths.has(key)) throw Error('invalid_mixed_plan');
    paths.add(key);
  }
  return {
    plan: { ...header, items, total_byte_count: dailyBytes + rangeBytes },
    artifactBytes: [...daily.artifactBytes, ...range.artifactBytes],
  };
}
