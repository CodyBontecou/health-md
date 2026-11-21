import { parseAgentDataStoredDate } from '../../domain/agent-data-time.js';
import { exactScalars } from '../../encoding/numbers.js';
import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

// The only admitted inputs are the three identical synthetic F planner frames.
// Their digests admit input, and never supply an artifact body, digest or ID.
const framePins = [
  [1617, 'ed205b7b80f844d4f07dcf818d5c28e5081f1807ef1fafeb04de366338f5fc07'],
  [2170, '6fe50e9b9a5cc0c14f25177a9af6c9a039c01a4f24f698b8bba07d9d64de59d6'],
  [3919, '30b8a62160f9345833e73cc719a790919deab5d805ddcfbdfd9d85dfdf248112'],
] as const;

interface Presentation {
  readonly key: string;
  readonly canonical_key: string;
  readonly display_name: string;
  readonly category: string;
  readonly unit: string;
  readonly notes: string;
  readonly statistic_order: readonly string[];
}
interface RenderConfiguration {
  readonly profile: string;
  readonly request_id: string;
  readonly session_id: string;
  readonly write_mode: 'overwrite';
  readonly paths: { readonly base_directory: string; readonly rollup_directory: string };
  readonly rollups: { readonly generated_at: string; readonly metrics: Readonly<Record<string, Presentation>> };
}
type NativeNumber =
  | { readonly representation: 'binary64'; readonly bits: string }
  | { readonly representation: 'unsigned_integer'; readonly decimal: string };
interface SemanticValue {
  readonly output_key: string;
  readonly rule: string;
  readonly days_counted: number;
  readonly primary_value: { readonly number: NativeNumber };
  readonly statistics: Readonly<Record<string, { readonly number: NativeNumber }>>;
}
interface CompletedSemanticResult {
  readonly rollups: readonly {
    readonly start_date: string;
    readonly end_date: string;
    readonly calendar_time_zone: string;
    readonly source_dates: readonly string[];
    readonly values: readonly SemanticValue[];
  }[];
}

type Json = string | number | readonly Json[] | { readonly [key: string]: Json };

function quote(value: string): string {
  return JSON.stringify(value).replaceAll('/', '\\/');
}

// The pinned projection uses only fixed ASCII keys and native Foundation layout.
function pretty(value: Json, depth = 0): string {
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'number') return String(value);
  const array = Array.isArray(value);
  const members = array
    ? value.map(member => pretty(member, depth + 1))
    : Object.keys(value).sort().map(key =>
      quote(key) + ' : ' + pretty((value as Readonly<Record<string, Json>>)[key]!, depth + 1));
  const indent = '  '.repeat(depth);
  const body = members.map(member => indent + '  ' + member).join(',\n');
  return (array ? '[' : '{') + '\n' + body + '\n' + indent + (array ? ']' : '}');
}

function display(value: NativeNumber): string {
  return value.representation === 'unsigned_integer'
    ? BigInt(value.decimal).toString()
    : String(exactScalars.binary64FromBits(value.bits)!);
}

function render(config: RenderConfiguration, semantic: CompletedSemanticResult, periodId: string): Uint8Array {
  const rollup = semantic.rollups[0]!;
  const value = rollup.values[0]!;
  const { statistic_order, ...presentation } = config.rollups.metrics[value.output_key]!;
  const metric = {
    ...presentation,
    days_counted: value.days_counted,
    primary_value: display(value.primary_value.number),
    rule: value.rule,
    statistics: statistic_order.map(name => ({
      name,
      value: display(value.statistics[name === 'daily_average' ? 'average_of_daily_values' : name]!.number),
    })),
  };
  const start = parseAgentDataStoredDate(rollup.start_date)!;
  const end = parseAgentDataStoredDate(rollup.end_date)!;
  const daysExpected = Number(end.days - start.days + 1n);
  const daysCounted = rollup.source_dates.length;
  return encodeUtf8(pretty({
    calendar_timezone: rollup.calendar_time_zone,
    categories: { [metric.category]: [metric] },
    coverage_percent: daysCounted / daysExpected * 100,
    days_counted: daysCounted,
    days_expected: daysExpected,
    end_date: rollup.end_date,
    generated_at: config.rollups.generated_at,
    metrics: [metric],
    period_id: periodId,
    rollup_period: 'range',
    rollup_rules_version: 11,
    schema: 'healthmd.rollup_summary',
    schema_profile: 'apple-rollup-v11',
    schema_version: 11,
    source_dates: rollup.source_dates,
    source_schema: 'healthmd.health_data',
    source_schema_profile: 'apple-v11',
    source_schema_version: 11,
    start_date: rollup.start_date,
    time_context: {
      calendar_timezone: rollup.calendar_time_zone,
      sleep_day_attribution: 'morning_ends',
      sleep_interval_clipping: 'none',
      sleep_owner_day_rule: 'session_end_date',
      timestamp_timezone: 'UTC',
    },
    type: 'health_rollup',
    units: { [metric.key]: metric.unit },
  }) + '\n')!;
}

/** Private replay comparator. The completed semantic frame is still supplied by retained Rust. */
export async function planAppleV11FRangeJsonShadow(
  frames: readonly [renderConfiguration: Uint8Array, completedSemanticResult: Uint8Array, renderBatch: Uint8Array],
  sha256: Sha256,
  cancellation: CancellationProbe,
) {
  function checkpoint() {
    if (cancellation.isCancelled()) throw Error('cancelled');
  }
  async function digest(chunks: readonly Uint8Array[]): Promise<string> {
    checkpoint();
    let hash: string;
    try {
      hash = await sha256(chunks);
    } catch {
      checkpoint();
      throw Error('hash_unavailable');
    }
    checkpoint();
    if (typeof hash !== 'string' || hash.length !== 64 || !/^[0-9a-f]{64}$/u.test(hash)) {
      throw Error('hash_unavailable');
    }
    return hash;
  }

  checkpoint();
  if (frames.length !== framePins.length
    || framePins.some(([length], index) => !(frames[index] instanceof Uint8Array) || frames[index]!.length !== length)) {
    throw Error('unsupported_frame_scope');
  }
  const snapshots = frames.map(frame => new Uint8Array(frame));
  for (const [index, [, expected]] of framePins.entries()) {
    if (await digest([new Uint8Array(snapshots[index]!)]) !== expected) throw Error('unsupported_frame_scope');
  }
  // Materialize only projections of the proven safe fixed frames. The batch
  // is scope evidence for the selected range. Its daily documents stay with Rust.
  const config = JSON.parse(decodeUtf8(snapshots[0]!)!) as RenderConfiguration;
  const semantic = JSON.parse(decodeUtf8(snapshots[1]!)!) as CompletedSemanticResult;
  const { start_date: start, end_date: end } = semantic.rollups[0]!;
  const periodId = start + '_to_' + end;
  const relativePath = [config.paths.base_directory, config.paths.rollup_directory, 'Range', periodId + '.json'].join('/');
  const bytes = render(config, semantic, periodId);
  const contentDigest = await digest([new Uint8Array(bytes)]);
  const mediaType = 'application/json';
  const identityChunks = [encodeUtf8('healthmd.artifact_id.v1\0')!];
  for (const field of [config.request_id, config.session_id, config.profile,
    relativePath, mediaType, config.write_mode, contentDigest]) {
    const encoded = encodeUtf8(field)!;
    const length = new Uint8Array(8);
    new DataView(length.buffer).setBigUint64(0, BigInt(encoded.length), false);
    identityChunks.push(length, encoded);
  }
  const artifactId = await digest(identityChunks);
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 2,
      request_id: config.request_id,
      session_id: config.session_id,
      profile: config.profile,
      items: [{
        artifact_id: artifactId, relative_path: relativePath, media_type: mediaType,
        write_mode: config.write_mode, byte_count: bytes.length, sha256: contentDigest,
      }],
      total_byte_count: bytes.length,
    },
    artifactBytes: bytes,
  };
}
