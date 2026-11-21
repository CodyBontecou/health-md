import { losslessJson } from '../encoding/json.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import { planAppleV7HistoricalBases } from './apple-v7-historical-bases-plan.js';
import { planAppleV7HistoricalCsv } from './apple-v7-historical-csv-plan.js';
import { planAppleV7HistoricalJsonMarkdown } from './apple-v7-historical-json-markdown-plan.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  readAppleV7HistoricalRequest,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const maximumRequestBytes = 6_144;
const projections = [
  ['csv', 'healthmd.apple_v7_historical_daily_csv_comparison', 'csv_presentation'],
  ['json_markdown', 'healthmd.apple_v7_historical_daily_json_markdown_comparison', 'markdown_presentation'],
  ['bases', 'healthmd.apple_v7_historical_daily_bases_comparison', 'bases_presentation'],
] as const;

function invalid(): never {
  throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}

async function readProjections(input: Uint8Array) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: maximumRequestBytes,
    yieldToHost: async () => {},
  });
  if (!parsed.ok || parsed.value.kind !== 'object' || parsed.value.entries.length !== projections.length) invalid();
  const fields = new Map(parsed.value.entries.map(({ key, value }) => [key, value]));
  async function read([name, schema, presentation]: (typeof projections)[number]) {
    const field = fields.get(name);
    const bytes = field?.kind === 'string' ? encodeUtf8(field.value) : undefined;
    if (bytes === undefined) invalid();
    const request = await readAppleV7HistoricalRequest(bytes, schema, presentation);
    return { bytes, request };
  }
  return Promise.all([read(projections[0]), read(projections[1]), read(projections[2])]);
}

/** Compare all four artifacts from one qualified Apple v7 archive capture. */
export async function planAppleV7HistoricalFourFormats(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const [csvInput, mixedInput, basesInput] = await readProjections(input);
  const common = csvInput.request;
  for (const { request } of [mixedInput, basesInput]) {
    if (request.requestId !== common.requestId || request.sessionId !== common.sessionId ||
        request.date !== common.date || request.steps !== common.steps || request.bodyFat !== common.bodyFat) invalid();
  }

  const csv = await planAppleV7HistoricalCsv(csvInput.bytes, sha256);
  const mixed = await planAppleV7HistoricalJsonMarkdown(mixedInput.bytes, sha256);
  const bases = await planAppleV7HistoricalBases(basesInput.bytes, sha256);
  const items = [...csv.plan.items, ...mixed.plan.items, ...bases.plan.items] as const;
  return {
    plan: {
      ...csv.plan,
      items,
      total_byte_count: csv.plan.total_byte_count + mixed.plan.total_byte_count + bases.plan.total_byte_count,
    },
    artifactBytes: [csv.artifactBytes, ...mixed.artifactBytes, bases.artifactBytes] as const,
  };
}
