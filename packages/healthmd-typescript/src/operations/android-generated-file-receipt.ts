import { compareStrings } from '../encoding/utf8.js';

interface GeneratedFileReceiptInput {
  readonly jobId: string;
  readonly destinationPath: string;
  readonly writtenPaths: readonly string[];
  readonly skippedPaths: readonly string[];
}

/** Render the native v2 receipt from outcomes already committed by the host. */
export function renderAndroidGeneratedFileReceipt(input: GeneratedFileReceiptInput): string {
  const { jobId, destinationPath, writtenPaths, skippedPaths } = input;
  if (Object.keys(input).length !== 4 ||
      typeof jobId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(jobId) ||
      typeof destinationPath !== 'string' || destinationPath.length === 0 ||
      !Array.isArray(writtenPaths) || !Array.isArray(skippedPaths) ||
      writtenPaths.length + skippedPaths.length === 0) {
    throw Error('invalid_generated_file_receipt');
  }
  compareStrings(destinationPath, destinationPath);
  const sortedPaths = (paths: readonly string[]) => {
    for (const path of paths) {
      if (typeof path !== 'string' || path.length === 0) throw Error('invalid_generated_file_receipt');
      compareStrings(path, path);
    }
    return [...paths].sort(compareStrings);
  };
  const written = sortedPaths(writtenPaths);
  const skipped = sortedPaths(skippedPaths);
  // Member order is the incumbent compact canonical JSON order.
  return JSON.stringify({
    destination_path: destinationPath,
    files_written: written.length,
    job_id: jobId,
    message: skipped.length === 0
      ? 'Android export files were committed to the explicit destination.'
      : 'Android export completed with skipped notes.',
    platform: 'android',
    relative_paths: written,
    schema: 'healthmd.android_direct_file_receipt',
    schema_version: 1,
    ...(skipped.length === 0 ? {} : { skipped_relative_paths: skipped }),
    status: 'success',
  });
}
