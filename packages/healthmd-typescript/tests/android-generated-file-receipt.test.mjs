import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAndroidGeneratedFileReceipt } from '../dist/operations/android-generated-file-receipt.js';

const jobId = '01234567-89ab-4cde-8012-3456789abced';

test('preserves native UTF-8 path order and the compact receipt bytes with skipped files', () => {
  const writtenPaths = Object.freeze(['𐀀.md', '\uE000.md', 'a/b.md']);
  const skippedPaths = Object.freeze(['z.md', 'a.md']);
  assert.equal(
    renderAndroidGeneratedFileReceipt({ jobId, destinationPath: '/synthetic/"Ω"', writtenPaths, skippedPaths }),
    '{"destination_path":"/synthetic/\\"Ω\\"","files_written":3,"job_id":"' + jobId +
      '","message":"Android export completed with skipped notes.","platform":"android",' +
      '"relative_paths":["a/b.md","\uE000.md","𐀀.md"],"schema":"healthmd.android_direct_file_receipt",' +
      '"schema_version":1,"skipped_relative_paths":["a.md","z.md"],"status":"success"}',
  );
});

test('refuses incomplete result metadata and non-Unicode paths', () => {
  const input = { jobId, destinationPath: 'C:\\synthetic', writtenPaths: ['daily.md'], skippedPaths: [] };
  for (const patch of [{ jobId: 'unknown' }, { destinationPath: '' }, { writtenPaths: [] },
    { skippedPaths: [1] }, { writtenPaths: ['\ud800.md'] }, { writtenPaths: ['../private.md'] },
    { skippedPaths: ['DAILY.MD'] }, { extra: true }]) {
    assert.throws(() => renderAndroidGeneratedFileReceipt({ ...input, ...patch }));
  }
});
