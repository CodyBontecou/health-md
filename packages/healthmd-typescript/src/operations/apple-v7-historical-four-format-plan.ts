import { losslessJson } from '../encoding/json.js';
import { encodeUtf8 } from '../encoding/utf8.js';
import {
  planAppleV7HistoricalBases,
  prepareAppleV7HistoricalBases,
} from './apple-v7-historical-bases-plan.js';
import {
  planAppleV7HistoricalCsv,
  prepareAppleV7HistoricalCsv,
} from './apple-v7-historical-csv-plan.js';
import {
  planAppleV7HistoricalJsonMarkdown,
  prepareAppleV7HistoricalJsonMarkdown,
} from './apple-v7-historical-json-markdown-plan.js';
import {
  AppleV7HistoricalJsonPlanFailure,
  readAppleV7HistoricalRequest,
  type AppleV7HistoricalSha256,
} from './internal/apple-v7-historical-plan.js';

const maximumRequestBytes = 6_144;
const structuralSchema = 'healthmd.apple_v7_structural_four_format_comparison';
const projections = [
  ['csv', 'healthmd.apple_v7_historical_daily_csv_comparison', 'csv_presentation'],
  ['json_markdown', 'healthmd.apple_v7_historical_daily_json_markdown_comparison', 'markdown_presentation'],
  ['bases', 'healthmd.apple_v7_historical_daily_bases_comparison', 'bases_presentation'],
] as const;

function invalid(): never {
  throw new AppleV7HistoricalJsonPlanFailure('invalid_request');
}

async function readProjections(input: Uint8Array, schema?: typeof structuralSchema) {
  if (!(input instanceof Uint8Array)) invalid();
  if (input.byteLength > maximumRequestBytes) throw new AppleV7HistoricalJsonPlanFailure('request_too_large');
  const parsed = await losslessJson.parse(new Uint8Array(input), {
    maximumBytes: maximumRequestBytes,
    yieldToHost: async () => {},
  });
  const fieldCount = projections.length + Number(schema !== undefined);
  if (!parsed.ok || parsed.value.kind !== 'object' || parsed.value.entries.length !== fieldCount) invalid();
  const fields = new Map(parsed.value.entries.map(({ key, value }) => [key, value]));
  if (fields.size !== fieldCount) invalid();
  if (schema !== undefined) {
    const actual = fields.get('schema');
    if (actual?.kind !== 'string' || actual.value !== schema) invalid();
  }
  async function read([name, childSchema, presentation]: (typeof projections)[number]) {
    const field = fields.get(name);
    const bytes = field?.kind === 'string' ? encodeUtf8(field.value) : undefined;
    if (bytes === undefined) invalid();
    const request = await readAppleV7HistoricalRequest(bytes, childSchema, presentation);
    return { bytes, request };
  }
  return Promise.all([read(projections[0]), read(projections[1]), read(projections[2])]);
}

type Projections = Awaited<ReturnType<typeof readProjections>>;

function requireSharedTuple([csvInput, mixedInput, basesInput]: Projections): void {
  const common = csvInput.request;
  for (const { request } of [mixedInput, basesInput]) {
    if (request.requestId !== common.requestId || request.sessionId !== common.sessionId ||
        request.date !== common.date || request.steps !== common.steps || request.bodyFat !== common.bodyFat) invalid();
  }
}

function completeFourFormats(
  csv: Awaited<ReturnType<typeof planAppleV7HistoricalCsv>>,
  mixed: Awaited<ReturnType<typeof planAppleV7HistoricalJsonMarkdown>>,
  bases: Awaited<ReturnType<typeof planAppleV7HistoricalBases>>,
) {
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

/** Compare all four artifacts from one qualified Apple v7 archive capture. */
export async function planAppleV7HistoricalFourFormats(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const inputs = await readProjections(input);
  requireSharedTuple(inputs);
  const [csv, mixed, bases] = inputs;
  return completeFourFormats(
    await planAppleV7HistoricalCsv(csv.bytes, sha256),
    await planAppleV7HistoricalJsonMarkdown(mixed.bytes, sha256),
    await planAppleV7HistoricalBases(bases.bytes, sha256),
  );
}

/** Compare the frozen two-metric presentation with new civil dates and exact admitted scalars. */
export async function planAppleV7HistoricalStructuralFourFormats(input: Uint8Array, sha256: AppleV7HistoricalSha256) {
  const inputs = await readProjections(input, structuralSchema);
  requireSharedTuple(inputs);
  for (const { request } of inputs) {
    const fatBits = request.fields.get('body_fat_percent_bits');
    // The shared reader admits integers for its older JSON contract. The
    // structural comparison requires .5 values and canonical scalar text.
    if (BigInt(request.steps).toString() !== request.steps || !Number.isInteger(request.bodyFat - 0.5) ||
        fatBits?.kind !== 'string' || fatBits.value.length !== 16) invalid();
  }
  const [csv, mixed, bases] = inputs;
  const finishCsv = prepareAppleV7HistoricalCsv(csv.request);
  const finishMixed = prepareAppleV7HistoricalJsonMarkdown(mixed.request);
  const finishBases = prepareAppleV7HistoricalBases(bases.request);
  // All presentations are admitted before the host receives any hash input.
  return completeFourFormats(await finishCsv(sha256), await finishMixed(sha256), await finishBases(sha256));
}
