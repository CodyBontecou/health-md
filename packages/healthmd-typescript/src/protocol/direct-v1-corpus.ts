import { exactScalars } from '../encoding/numbers.js';

interface Manifest {
  readonly itemID: string;
  readonly byteCount: string;
  readonly sha256?: string;
}

interface Segment {
  readonly itemID: string;
  readonly offset: string;
  readonly itemByteCount: string;
  readonly isFinalSegment: boolean;
}

interface Partition {
  readonly index: string;
  readonly byteCount: string;
  readonly itemSegment?: Segment;
}

interface RawIdentity {
  readonly schema: string;
  readonly schemaVersion: number;
  readonly date: string;
  readonly archive?: { readonly schema: string; readonly schemaVersion: number };
}

interface CorpusReader {
  append(index: string): Promise<void>;
  digest(): Promise<string>;
  rawIdentity(): Promise<RawIdentity | null>;
}

type Corpus = {
  readonly manifests: readonly Manifest[];
  readonly partitions: readonly Partition[];
} & (
  { readonly mode: 'raw'; readonly resolvedDates: readonly string[]; readonly expectsArchive: boolean } |
  { readonly mode: 'file' }
);

type CorpusResult =
  | { readonly status: 'verified'; readonly sourceVersions: readonly (readonly [string, 7 | 8])[] }
  | { readonly status: 'invalid_transfer' | 'storage_error' };

const invalid = { status: 'invalid_transfer' } as const;
const storageError = { status: 'storage_error' } as const;
const emptyDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function signed(value: string): bigint | undefined {
  const parsed = exactScalars.parseI64(value);
  return parsed?.toString() === value ? parsed : undefined;
}

function fileID(value: string): string | undefined {
  if (value.length === 32) return /^[0-9a-f]{32}$/i.test(value) ? value.toLowerCase() : undefined;
  let hyphenated = value;
  if (value.length === 45 && value.startsWith('urn:uuid:')) hyphenated = value.slice(9);
  if (value.length === 38 && value.startsWith('{') && value.endsWith('}')) hyphenated = value.slice(1, -1);
  if (hyphenated.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(hyphenated)) {
    return hyphenated.replaceAll('-', '').toLowerCase();
  }
}

function versionFor(identity: RawIdentity | null, date: string, expectsArchive: boolean): 7 | 8 | undefined {
  if (!identity || identity.schema !== 'healthmd.health_data' || identity.date !== date ||
      (identity.schemaVersion !== 7 && identity.schemaVersion !== 8)) return;
  const { archive } = identity;
  if (expectsArchive ? archive?.schema !== 'healthmd.healthkit_records' || archive.schemaVersion !== 1 : archive !== undefined) return;
  return identity.schemaVersion;
}

/** Validate the committed corpus in native traversal order. The host owns paths, staging and file I/O. */
export async function verifyDirectV1Corpus(
  corpus: Corpus,
  openReader: (item: Readonly<Manifest>) => Promise<CorpusReader>,
): Promise<CorpusResult> {
  const { mode } = corpus;
  if (mode === 'raw' && corpus.manifests.length !== corpus.resolvedDates.length) return invalid;
  const manifests = new Map<string, Manifest>();
  for (const manifest of corpus.manifests) {
    const key = mode === 'raw' ? manifest.itemID : fileID(manifest.itemID);
    if (key === undefined || manifests.has(key)) return invalid;
    manifests.set(key, { ...manifest });
  }

  const groups = new Map<string, (Partition & { readonly itemSegment: Segment })[]>();
  for (const partition of corpus.partitions) {
    const segment = partition.itemSegment;
    if (!segment) return invalid;
    const key = mode === 'raw' ? segment.itemID : fileID(segment.itemID);
    if (key === undefined || (mode === 'file' && !manifests.has(key))) return invalid;
    const list = groups.get(key) ?? [];
    if (list.length === 0) groups.set(key, list);
    list.push({ ...partition, itemSegment: { ...segment } });
  }

  const order = mode === 'raw' ? [...corpus.resolvedDates] : [...manifests.keys()].sort();
  const expectsArchive = mode === 'raw' && corpus.expectsArchive;
  const versions = new Map<string, 7 | 8>();
  let sourceVersion: 7 | 8 | undefined;
  try {
    for (const key of order) {
      const manifest = manifests.get(key);
      if (!manifest) return invalid;
      const length = signed(manifest.byteCount);
      if (length === undefined || length < 0n) return invalid;
      const parts = groups.get(key) ?? [];
      if (length === 0n) {
        if (parts.length !== 0 || manifest.sha256 !== (mode === 'raw' ? undefined : emptyDigest)) return invalid;
        continue;
      }

      const reader = await openReader({ ...manifest });
      let offset = 0n;
      for (const { index, byteCount, itemSegment } of parts) {
        const position = signed(index);
        const bytes = signed(byteCount);
        if (itemSegment.offset !== offset.toString() || itemSegment.itemByteCount !== manifest.byteCount ||
            position === undefined || position < 0n || bytes === undefined || bytes < 0n) return invalid;
        await reader.append(index);
        offset += bytes;
      }
      const complete = offset === length && parts.at(-1)?.itemSegment.isFinalSegment;
      // Raw hashes its staged file before testing the terminal segment. File hashing is already streaming.
      const digest = mode === 'raw' || complete ? await reader.digest() : undefined;
      if (!complete || digest !== (manifest.sha256 ?? '')) return invalid;
      if (mode === 'raw') {
        const version = versionFor(await reader.rawIdentity(), manifest.itemID, expectsArchive);
        if (version === undefined || (sourceVersion !== undefined && version !== sourceVersion)) return invalid;
        sourceVersion = version;
        versions.set(manifest.itemID, version);
      }
    }
  } catch {
    return storageError;
  }
  return { status: 'verified', sourceVersions: [...versions].sort(([left], [right]) => left < right ? -1 : Number(left > right)) };
}
