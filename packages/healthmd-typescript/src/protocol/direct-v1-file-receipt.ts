import { losslessJson } from '../encoding/json.js';
import { exactScalars } from '../encoding/numbers.js';
import type { ByteSink, JsonValue } from '../encoding/types.js';
import { admitGeneratedFilePath, generatedFilePathKeysConflict } from '../operations/internal/generated-file-path.js';
import { InvalidRawMetadata, num, object, signed, str, strings } from './direct-v1-raw-metadata.js';

type WriteMode = 'overwrite' | 'append' | 'merge_markdown' | 'merge_markdown_preserving_preamble';
type Yield = () => Promise<void>;

interface FileDisposition {
  readonly path: string;
  readonly generatedByteCount: string;
  readonly generatedSHA256: string;
  readonly writeMode: WriteMode;
  readonly skipped: boolean;
  readonly commit?: {
    readonly path: string;
    readonly committed: boolean;
    readonly sha256: string;
  };
}

interface FileReceiptInput {
  readonly jobID: string;
  readonly destination: string;
  readonly status: 'success' | 'partial_success';
  readonly successCount: string;
  readonly totalCount: string;
  readonly failedDates: readonly string[];
  /** A validated native observation from the accepted request. */
  readonly historyObservationJSON?: string;
  readonly files: readonly FileDisposition[];
}

interface HistorySink extends ByteSink {
  /** Digest of exactly the staged bytes written to this sink. */
  sha256(): Promise<string>;
}

type Result =
  | { readonly status: 'written'; readonly byteCount: string;
      readonly sidecar?: { readonly path: string; readonly byteCount: string; readonly sha256: string } }
  | { readonly status: 'invalid_transfer' | 'storage_error' };

const maximumMetadataBytes = 64 * 1024 ** 2;
const sidecarDirectory = '.healthmd/history-observations';
const digest = /^[0-9a-f]{64}$/;
const uuid = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/;
const isMode = new Set<WriteMode>(['overwrite', 'append', 'merge_markdown', 'merge_markdown_preserving_preamble']);

class InvalidReceipt extends Error {}

async function write(value: JsonValue, sink: ByteSink, yieldToHost: Yield): Promise<string> {
  let length = 0;
  await losslessJson.writeCanonical(value, {
    async write(bytes) {
      length += bytes.length;
      if (length > maximumMetadataBytes) throw new InvalidReceipt();
      await sink.write(bytes);
    },
  }, yieldToHost);
  return length.toString();
}

function historyArtifact(file: FileDisposition): JsonValue {
  const key = admitGeneratedFilePath(file.path);
  const commit = file.commit;
  if (key === undefined || generatedFilePathKeysConflict(key, sidecarDirectory) ||
      !commit?.committed || commit.path !== file.path ||
      !digest.test(file.generatedSHA256) || !digest.test(commit.sha256) ||
      !isMode.has(file.writeMode) ||
      (file.writeMode === 'overwrite' && file.generatedSHA256 !== commit.sha256)) throw new InvalidReceipt();
  return object({
    relative_path: str(file.path), write_mode: str(file.writeMode),
    generated_byte_count: num(file.generatedByteCount),
    generated_sha256: str(file.generatedSHA256), committed_sha256: str(commit.sha256),
  });
}

/** Render the Direct v1 receipt and optional history sidecar from native commit facts. */
export async function writeDirectV1FileReceipt(
  input: FileReceiptInput, receipt: ByteSink, history: HistorySink, yieldToHost: Yield,
): Promise<Result> {
  const { jobID, status, destination, successCount, totalCount, historyObservationJSON } = input;
  if (!uuid.test(jobID) || input.files.length > 100_000 ||
      (status !== 'success' && status !== 'partial_success')) return { status: 'invalid_transfer' };
  try {
    const failedDates = strings(input.failedDates);
    const successes = signed(successCount);
    const days = signed(totalCount);
    if (!exactScalars.encodeUtf8(destination) ||
        input.failedDates.some(date => !exactScalars.encodeUtf8(date)) ||
        input.files.some(file => !exactScalars.encodeUtf8(file.path))) throw new InvalidReceipt();
    const files = [...input.files].sort((left, right) => exactScalars.compareStrings(left.path, right.path));
    const written: string[] = [];
    const skipped: string[] = [];
    const artifacts: JsonValue[] = [];
    let totalBytes = 0n;
    for (const file of files) {
      const bytes = signed(file.generatedByteCount);
      if (bytes < 0n) throw new InvalidReceipt();
      totalBytes += bytes;
      if (file.skipped) {
        skipped.push(file.path);
      } else {
        if (historyObservationJSON !== undefined) {
          if (written.at(-1) === file.path) throw new InvalidReceipt();
          artifacts.push(historyArtifact(file));
        }
        written.push(file.path);
      }
    }
    signed(totalBytes.toString());
    // Keep the native failure order and compute the sidecar descriptor before the receipt.
    let observation: JsonValue | undefined;
    let sidecar: Extract<Result, { status: 'written' }>['sidecar'];
    if (historyObservationJSON !== undefined) {
      const bytes = exactScalars.encodeUtf8(historyObservationJSON);
      if (!bytes) throw new InvalidReceipt();
      const value = await losslessJson.parse(bytes, { maximumBytes: maximumMetadataBytes, yieldToHost });
      if (!value.ok || value.value.kind !== 'object') throw new InvalidReceipt();
      observation = value.value;
      const byteCount = await write(object({
        schema: str('healthmd.export_history_file_receipt'), schema_version: num(1),
        history_observation: observation, artifacts: { kind: 'array', items: artifacts },
      }), history, yieldToHost);
      const sha256 = await history.sha256();
      if (!digest.test(sha256)) throw Error('unavailable staged history digest');
      sidecar = { path: `${sidecarDirectory}/${jobID.toLowerCase()}.json`, byteCount, sha256 };
    }
    const byteCount = await write(object({
      job_id: str(jobID), status: str(status), destination_path: str(destination),
      files_written: num(written.length), total_bytes: num(totalBytes),
      relative_paths: strings(written), success_count: num(successes), total_count: num(days),
      failed_date_identifiers: failedDates,
      message: str(skipped.length ? 'iPhone export completed with skipped notes.'
        : 'iPhone export files were committed to the explicit destination.'),
      ...(skipped.length ? { skipped_relative_paths: strings(skipped) } : {}),
      ...(sidecar && observation ? {
        history_observation: observation,
        history_sidecar: object({ relative_path: str(sidecar.path), byte_count: num(sidecar.byteCount), sha256: str(sidecar.sha256) }),
      } : {}),
    }), receipt, yieldToHost);
    return { status: 'written', byteCount, ...(sidecar ? { sidecar } : {}) };
  } catch (error) {
    return { status: error instanceof InvalidReceipt || error instanceof InvalidRawMetadata ? 'invalid_transfer' : 'storage_error' };
  }
}
