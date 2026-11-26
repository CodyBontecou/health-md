interface Integrity {
  readonly byteCount: string;
  readonly sha256: string;
}

interface RetainedArtifact extends Integrity {
  readonly historySHA256?: string;
}

interface RetainedSidecar extends Integrity {
  /** An identity for the receipt's exact relative path. The reader owns actual paths. */
  readonly pathTag: string;
}

interface ReceiptFacts {
  readonly jobID: string;
  readonly skippedPathTags: readonly string[];
  readonly historySHA256?: string;
  readonly sidecar?: RetainedSidecar;
}

interface JournalFacts extends ReceiptFacts {
  /** Digest of the full native request binding, including fractional creation time. */
  readonly requestSHA256: string;
  readonly manifestStatuses: readonly string[];
}

interface RetainedJob {
  readonly mode: 'raw' | 'file';
  readonly jobID: string;
  readonly requestSHA256: string;
  readonly rawProfile?: 'canonical_source_records_v1' | 'health_data_projection';
  readonly artifact?: RetainedArtifact;
}

type Failure = { readonly status: 'invalid_transfer' | 'storage_error' };
type Probe<T> = { readonly status: 'read'; readonly value: T } | Failure;

interface Reader {
  inspectArtifact(): Promise<Probe<Integrity>>;
  readReceipt(): Promise<Probe<ReceiptFacts>>;
  readJournal(): Promise<Probe<JournalFacts>>;
  inspectSidecar(): Promise<Probe<Integrity>>;
}

type RetainedResult = Failure
  | { readonly status: 'verified'; readonly mode: 'raw'; readonly responseStatus: 'success' | 'partial_success' }
  | { readonly status: 'verified'; readonly mode: 'file' };

const invalid = { status: 'invalid_transfer' } as const;
const partialStatuses = new Set(['partial', 'failed', 'cancelled', 'missing']);

function sameIntegrity(actual: Integrity, expected: Integrity) {
  return actual.byteCount === expected.byteCount && actual.sha256 === expected.sha256;
}

function sameSidecar(actual?: RetainedSidecar, expected?: RetainedSidecar) {
  if (!actual || !expected) return actual === expected;
  return actual.pathTag === expected.pathTag && sameIntegrity(actual, expected);
}

/** Revalidate the retained result in native read order. The host owns every file handle and path. */
export async function verifyDirectV1RetainedResult(job: RetainedJob, reader: Reader): Promise<RetainedResult> {
  const { mode, rawProfile, jobID, requestSHA256 } = job;
  if (!job.artifact || (mode === 'raw' && rawProfile === undefined)) return invalid;
  const artifact = { ...job.artifact };

  try {
    const inspected = await reader.inspectArtifact();
    if (inspected.status !== 'read') return inspected;
    if (!sameIntegrity(inspected.value, artifact)) return invalid;

    let receipt: ReceiptFacts | undefined;
    if (mode === 'file') {
      const parsed = await reader.readReceipt();
      if (parsed.status !== 'read') return parsed;
      const { skippedPathTags, sidecar } = parsed.value;
      receipt = {
        ...parsed.value, skippedPathTags: [...skippedPathTags],
        ...(sidecar === undefined ? {} : { sidecar: { ...sidecar } }),
      };
    }

    const loaded = await reader.readJournal();
    if (loaded.status !== 'read') return loaded;
    const journal = loaded.value;
    if (journal.jobID !== jobID || journal.requestSHA256 !== requestSHA256 ||
        journal.historySHA256 !== artifact.historySHA256) return invalid;

    if (!receipt) {
      return {
        status: 'verified', mode: 'raw',
        responseStatus: journal.manifestStatuses.some(status => partialStatuses.has(status)) ? 'partial_success' : 'success',
      };
    }
    const skipped = receipt.skippedPathTags;
    if (receipt.jobID !== journal.jobID || receipt.historySHA256 !== journal.historySHA256 ||
        skipped.length !== journal.skippedPathTags.length ||
        skipped.some((path, index) => path !== journal.skippedPathTags[index]) ||
        !sameSidecar(receipt.sidecar, journal.sidecar)) return invalid;

    if (receipt.sidecar) {
      const inspectedSidecar = await reader.inspectSidecar();
      if (inspectedSidecar.status !== 'read') return inspectedSidecar;
      if (!sameIntegrity(inspectedSidecar.value, receipt.sidecar)) return invalid;
    }
    return { status: 'verified', mode: 'file' };
  } catch {
    return { status: 'storage_error' };
  }
}
