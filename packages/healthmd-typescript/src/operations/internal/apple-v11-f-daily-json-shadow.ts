import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';
import type { CancellationProbe } from '../android-frozen-daily-shadow.types.js';

type Sha256 = (chunks: readonly Uint8Array[]) => Promise<string>;

// These two exact, bounded synthetic F frames authorize this private projection.
const configPin = { length: 1617, sha256: 'ed205b7b80f844d4f07dcf818d5c28e5081f1807ef1fafeb04de366338f5fc07' };
const batchPin = { length: 3919, sha256: '30b8a62160f9345833e73cc719a790919deab5d805ddcfbdfd9d85dfdf248112' };

interface RenderConfiguration {
  readonly profile: 'apple_health_data_v11';
  readonly request_id: string;
  readonly session_id: string;
  readonly write_mode: 'overwrite';
  readonly paths: {
    readonly base_directory: string;
    readonly filename_template: string;
    readonly format_folders: { readonly json: string };
    readonly folder_template: string;
  };
}

interface RenderBatch {
  readonly days: readonly {
    readonly owner_date: string;
    readonly profile_documents: { readonly json_root: DailyJson };
  }[];
}

// Only the ordered document kinds present in these two captured native frames.
type DailyJson = { readonly value_type: 'string'; readonly value: string }
  | { readonly value_type: 'number'; readonly decimal: string }
  | { readonly value_type: 'object'; readonly entries: readonly { readonly key: string; readonly value: DailyJson }[] };

function foundationString(value: string): string {
  return JSON.stringify(value).replaceAll('/', '\\/');
}

function lexicalOrder(left: string, right: string): number {
  return left < right ? -1 : left === right ? 0 : 1;
}

function renderFoundationDocument(value: DailyJson, depth = 0): string {
  if (value.value_type === 'string') return foundationString(value.value);
  // The captured wire decimal is already validated by native Rust. Emit its
  // exact spelling without converting through JavaScript binary64.
  if (value.value_type === 'number') return value.decimal;
  const indent = '  '.repeat(depth);
  // All admitted key names are ASCII. Rust Foundation order uses folded key
  // order followed by original spelling.
  const entries = [...value.entries].sort((left, right) =>
    lexicalOrder(left.key.toLowerCase(), right.key.toLowerCase()) || lexicalOrder(left.key, right.key));
  const members = entries.map(({ key, value: member }) =>
    indent + '  ' + foundationString(key) + ' : ' + renderFoundationDocument(member, depth + 1));
  return '{\n' + members.join(',\n') + '\n' + indent + '}';
}

/** Private comparison for the two daily items of the archived Apple v11 F plan. */
export async function planAppleV11FDailyJsonShadow(
  frames: readonly [renderConfiguration: Uint8Array, renderBatch: Uint8Array],
  sha256: Sha256,
  cancellation: CancellationProbe,
) {
  function checkpoint() {
    if (cancellation.isCancelled()) throw Error('cancelled');
  }

  async function digest(chunks: readonly Uint8Array[]): Promise<string> {
    checkpoint();
    let value: string;
    try {
      value = await sha256(chunks);
    } catch {
      checkpoint();
      throw Error('hash_unavailable');
    }
    checkpoint();
    if (typeof value !== 'string' || value.length !== 64 || !/^[0-9a-f]{64}$/u.test(value)) {
      throw Error('hash_unavailable');
    }
    return value;
  }

  checkpoint();
  const [rawConfig, rawBatch] = frames;
  if (frames.length !== 2 || !(rawConfig instanceof Uint8Array) || rawConfig.length !== configPin.length
      || !(rawBatch instanceof Uint8Array) || rawBatch.length !== batchPin.length) {
    throw Error('unsupported_frame_scope');
  }
  const configCopy = new Uint8Array(rawConfig);
  const batchCopy = new Uint8Array(rawBatch);
  if (await digest([new Uint8Array(configCopy)]) !== configPin.sha256
      || await digest([new Uint8Array(batchCopy)]) !== batchPin.sha256) {
    throw Error('unsupported_frame_scope');
  }

  const config = JSON.parse(decodeUtf8(configCopy)!) as RenderConfiguration;
  const batch = JSON.parse(decodeUtf8(batchCopy)!) as RenderBatch;
  const { paths } = config;
  const mediaType = 'application/json';
  const idPrefix = encodeUtf8('healthmd.artifact_id.v1\0')!;

  async function artifact(day: RenderBatch['days'][number]) {
    const bytes = encodeUtf8(renderFoundationDocument(day.profile_documents.json_root))!;
    const owner = day.owner_date;
    const relativePath = [
      paths.base_directory, paths.format_folders.json, paths.folder_template.replaceAll('{date}', owner),
      paths.filename_template.replaceAll('{date}', owner) + '.json',
    ].filter(segment => segment.length > 0).join('/');
    const contentDigest = await digest([new Uint8Array(bytes)]);
    const identity: Uint8Array[] = [new Uint8Array(idPrefix)];
    for (const field of [config.request_id, config.session_id, config.profile, relativePath,
      mediaType, config.write_mode, contentDigest]) {
      const encoded = encodeUtf8(field)!;
      const size = new Uint8Array(8);
      new DataView(size.buffer).setBigUint64(0, BigInt(encoded.length), false);
      identity.push(size, encoded);
    }
    return { bytes, item: {
      artifact_id: await digest(identity),
      relative_path: relativePath,
      media_type: mediaType,
      write_mode: config.write_mode,
      byte_count: bytes.length,
      sha256: contentDigest,
    } };
  }

  const artifacts: Awaited<ReturnType<typeof artifact>>[] = [];
  for (const day of batch.days) artifacts.push(await artifact(day));
  return {
    plan: {
      schema: 'healthmd.artifact_plan',
      artifact_plan_version: 2,
      request_id: config.request_id,
      session_id: config.session_id,
      profile: config.profile,
      items: artifacts.map(({ item }) => item),
      total_byte_count: artifacts.reduce((sum, { item }) => sum + item.byte_count, 0),
    },
    artifactBytes: artifacts.map(({ bytes }) => bytes),
  };
}
