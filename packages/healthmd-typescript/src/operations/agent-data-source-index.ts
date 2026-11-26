import { losslessJson } from '../encoding/json.js';
import { parseDailyIndex, projectDailyIndex } from './agent-data-daily-ingest-index.js';
import { isIngestDigest } from './agent-data-ingest-manifest.js';
import { parseRawJson, parseRawNdjson, parseRawNdjsonLines, projectRawIndex } from './agent-data-raw-ingest-index.js';
import { sqliteSchemaVersion, type AgentDataIndexSource } from './internal/agent-data-index-values.js';

const maximumJsonBytes = 64 * 1_048_576;

/** Index one manifest-free source snapshot after the host selects a candidate and reads its bytes. */
export async function deriveAgentDataSourceIndex(
  relativePath: string, physicalFormat: 'json' | 'ndjson', bytes: Uint8Array,
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
  schemaVersion: (value: bigint | undefined) => string | null = sqliteSchemaVersion,
) {
  const owned = new Uint8Array(bytes);
  const sha256 = await hash(owned);
  if (!isIngestDigest(sha256)) throw Error('invalid Agent Data artifact hash');
  const artifact = {
    sha256, relativePath, byteCount: owned.length, physicalFormat,
    mediaType: physicalFormat === 'json' ? 'application/json' : 'application/x-ndjson',
  };

  if (physicalFormat === 'ndjson') return projectNdjsonSource(() => artifact, await parseRawNdjson(owned, yieldToHost), hash);

  const decoded = await losslessJson.parse(owned, { maximumBytes: maximumJsonBytes, yieldToHost });
  if (!decoded.ok) return { status: 'invalid' } as const;
  const daily = parseDailyIndex(decoded.value);
  if (daily === 'invalid') return { status: 'invalid' } as const;
  if (daily === undefined) return { status: 'ignored' } as const;
  if (daily !== 'outside_scope') return projectDailyIndex(artifact, daily, hash, schemaVersion);
  const raw = parseRawJson(decoded.value);
  if (raw === undefined || typeof raw === 'string') return { status: 'invalid' } as const;
  return projectRawIndex(artifact, raw, hash);
}

type NdjsonParse = Awaited<ReturnType<typeof parseRawNdjsonLines>>;

function projectNdjsonSource(
  artifact: () => AgentDataIndexSource, parsed: NdjsonParse, hash: (bytes: Uint8Array) => Promise<string>,
) {
  if (parsed === 'ignored') return { status: 'ignored' } as const;
  if (parsed === undefined || parsed === 'outside_scope') return { status: 'invalid' } as const;
  return projectRawIndex(artifact(), parsed, hash);
}

/** Finalize a directory source after its bound stream has supplied the exact artifact digest. */
export async function deriveAgentDataStreamingNdjsonIndex(
  relativePath: string, byteCount: bigint, lines: AsyncIterable<Uint8Array>, finish: () => string,
  hash: (bytes: Uint8Array) => Promise<string>, yieldToHost: () => Promise<void>,
) {
  const parsed = await parseRawNdjsonLines(lines, yieldToHost);
  return projectNdjsonSource(() => {
    const sha256 = finish();
    if (!isIngestDigest(sha256)) throw Error('invalid Agent Data artifact hash');
    return { sha256, relativePath, byteCount, physicalFormat: 'ndjson', mediaType: 'application/x-ndjson' };
  }, parsed, hash);
}
