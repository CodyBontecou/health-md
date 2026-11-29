import { createHash } from 'node:crypto';
import { readPrivateJsonFrames } from './private-json-frames.mjs';
import { replayExportResult } from './export-result-replay.mjs';

const kotlinDirectFixture = new Map([
  ['JSON', { byteCount: 19_984, sha256: 'c31e5c89c607a572310cde42e0a302a858da513e217306c225353a5b1192a830' }],
  ['NDJSON', { byteCount: 20_077, sha256: 'c1a620646617af4bd2138064c257ebf07bc7cfc2a1f1eeb0f4e1b50bbd311a66' }],
]);
const kotlinDirectBinding = {
  providerId: 'health_connect',
  scope: 'SELECTED_RECORD_TYPES',
  selectedMetricIds: ['steps', 'weight'],
  includeExerciseRoutes: false,
  timeZoneId: 'UTC',
  startDate: '2026-07-01',
  endDate: '2026-07-01',
  snapshotStatus: 'PARTIAL',
  logicalSha256: '3179e6a82aaed32a543e10c08e4f16144499a3bcdd3dc9e8276396a8a269ac47',
};

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) throw Error('native permission boundary required');
  const lines = readPrivateJsonFrames(process.stdin, 4 * Math.ceil(2 * 1024 * 1024 / 3) + 4096);
  const receive = async () => {
    const { done, value } = await lines.next();
    if (done || !value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid native frame');
    return value;
  };
  const send = value => new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
  });
  try {
    const probe = await receive();
    if (Object.keys(probe).length !== 1 || probe.probe !== 1) throw Error('invalid native probe');
    await send({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
    const frame = await receive();
    switch (frame.role) {
      case 'direct_v1_job_status_replay':
      case 'direct_v2_job_status_replay':
      case 'direct_source_status_compare':
      case 'direct_bound_resume_compare':
      case 'direct_bound_cancellation_compare': {
        const { replayDirectCommandResult } = await import('./direct-command-result-replay.mjs');
        const receipt = await replayDirectCommandResult(frame);
        if (receipt.consumed !== 1 || receipt.stderrBytes !== 0) throw Error('unmatched native command comparison');
        await send(receipt);
        break;
      }
      case 'direct_trust_result_compare': {
        const { replayDirectTrustResult } = await import('./direct-trust-result-replay.mjs');
        await send(await replayDirectTrustResult(frame));
        break;
      }
      case 'direct_export_invocation_compare': {
        const { compareDirectExportInvocation } = await import('./direct-export-invocation-runner.mjs');
        await send(await compareDirectExportInvocation(frame));
        break;
      }
      case 'mcp_query_plan_replay':
      case 'direct_query_replay': {
        const replay = frame.role === 'direct_query_replay'
          ? (await import('./direct-query-replay.mjs')).replayDirectQuery
          : (await import('./query-plan-replay.mjs')).replayQueryPlan;
        await send(await replay(frame));
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid native query close');
        }
        return;
      }
      case 'mcp_local_read_only_source_records_traverse':
      case 'mcp_local_read_only_source_records_publish':
      case 'mcp_local_read_only_metadata_replay': {
        const { presentLiveReadOnlySourceRecords, replayLocalReadOnlyMetadata } =
          await import('./local-read-only-metadata-replay.mjs');
        const run = frame.version === 2 ? presentLiveReadOnlySourceRecords : replayLocalReadOnlyMetadata;
        await send(await run(frame, async requested => {
          await send({ requested: requested.toString('base64') });
          return receive();
        }));
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid native metadata close');
        }
        return;
      }
      case 'mcp_query_result_replay': {
        const { replayQueryResult } = await import('./query-result-replay.mjs');
        await send(await replayQueryResult(frame));
        break;
      }
      case 'direct_cli_hello_compare':
      case 'direct_v1_transfer_negotiation_compare':
      case 'direct_v1_export_request_wire_compare':
      case 'direct_v1_export_request_wire_candidate':
      case 'direct_v1_session_binding_compare':
      case 'direct_v1_partition_disposition_compare':
      case 'direct_v1_partition_progress_compare':
      case 'direct_v1_finalization_compare':
      case 'direct_v1_file_receipt_compare':
      case 'direct_v1_file_commit_compare':
      case 'direct_v1_file_admission_compare':
      case 'direct_v1_raw_admission_compare':
      case 'direct_v1_export_control_compare':
      case 'direct_v1_terminal_control_compare':
      case 'direct_v1_job_admission_compare':
      case 'direct_durable_export_open_compare':
      case 'direct_v2_export_binding_compare':
      case 'direct_v2_destination_identity_compare':
      case 'direct_v2_manifest_admission_compare':
      case 'direct_v2_session_binding_compare':
      case 'direct_v2_partition_admission_compare':
      case 'direct_v2_partition_progress_compare':
      case 'direct_v2_finalization_compare':
      case 'direct_v1_corpus_compare':
      case 'direct_v1_retained_result_compare':
      case 'direct_v3_query_request_compare':
      case 'direct_v3_query_reply_compare': {
        const context = frame.role === 'direct_v3_query_reply_compare' && frame.version === 2 ? await receive() : undefined;
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid native Direct control close');
        }
        if (frame.role === 'direct_v1_retained_result_compare') {
          const { replayDirectV1RetainedResult } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV1RetainedResult(frame));
        } else if (frame.role === 'direct_v1_corpus_compare') {
          const { replayDirectV1Corpus } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV1Corpus(frame));
        } else if (frame.role === 'direct_v2_finalization_compare') {
          const { replayDirectV2Finalization } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV2Finalization(frame));
        } else if (frame.role === 'direct_v2_partition_progress_compare') {
          const { replayDirectV2PartitionProgress } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV2PartitionProgress(frame));
        } else if (frame.role === 'direct_v2_partition_admission_compare') {
          const { replayDirectV2PartitionAdmission } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV2PartitionAdmission(frame));
        } else if (frame.role === 'direct_v2_session_binding_compare') {
          const { replayDirectV2SessionBinding } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV2SessionBinding(frame));
        } else if (frame.role === 'direct_v2_manifest_admission_compare') {
          const { replayDirectV2ManifestAdmission } = await import('./direct-v2-manifest-admission-replay.mjs');
          await send(replayDirectV2ManifestAdmission(frame));
        } else if (frame.role === 'direct_v2_destination_identity_compare') {
          const { replayDirectV2DestinationIdentity } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV2DestinationIdentity(frame));
        } else if (frame.role === 'direct_v2_export_binding_compare') {
          const { replayDirectV2ExportBinding } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV2ExportBinding(frame));
        } else if (frame.role === 'direct_durable_export_open_compare') {
          const { replayDirectDurableExportOpen } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectDurableExportOpen(frame));
        } else if (frame.role === 'direct_v1_job_admission_compare') {
          const { replayDirectV1JobAdmission } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV1JobAdmission(frame));
        } else if (frame.role === 'direct_v1_terminal_control_compare') {
          const { replayDirectV1TerminalControl } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV1TerminalControl(frame));
        } else if (frame.role === 'direct_v1_export_control_compare') {
          const { replayDirectV1ExportControl } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV1ExportControl(frame));
        } else if (frame.role === 'direct_v1_raw_admission_compare') {
          const { replayDirectV1RawAdmission } = await import('./direct-v1-raw-response-replay.mjs');
          await send(replayDirectV1RawAdmission(frame));
        } else if (frame.role === 'direct_v1_file_admission_compare') {
          const { replayDirectV1FileAdmission } = await import('./direct-v1-file-receipt-replay.mjs');
          await send(replayDirectV1FileAdmission(frame));
        } else if (frame.role === 'direct_v1_file_commit_compare') {
          const { replayDirectV1FileCommit } = await import('./direct-v1-file-receipt-replay.mjs');
          await send(replayDirectV1FileCommit(frame));
        } else if (frame.role === 'direct_v1_file_receipt_compare') {
          const { replayDirectV1FileReceipt } = await import('./direct-v1-file-receipt-replay.mjs');
          await send(await replayDirectV1FileReceipt(frame));
        } else if (frame.role === 'direct_v1_finalization_compare') {
          const { replayDirectV1Finalization } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV1Finalization(frame));
        } else if (frame.role === 'direct_v1_partition_progress_compare') {
          const { replayDirectV1PartitionProgress } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV1PartitionProgress(frame));
        } else if (frame.role === 'direct_v1_partition_disposition_compare') {
          const { replayDirectV1PartitionDisposition } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV1PartitionDisposition(frame));
        } else if (frame.role === 'direct_v1_session_binding_compare') {
          const { replayDirectV1SessionBinding } = await import('./direct-cli-hello-replay.mjs');
          await send(replayDirectV1SessionBinding(frame));
        } else if (frame.role === 'direct_v1_export_request_wire_compare' ||
                   frame.role === 'direct_v1_export_request_wire_candidate') {
          const { replayDirectV1ExportRequestWire } = await import('./direct-cli-hello-replay.mjs');
          await send(await replayDirectV1ExportRequestWire(frame));
        } else if (frame.role === 'direct_cli_hello_compare' || frame.role === 'direct_v1_transfer_negotiation_compare') {
          const { replayDirectCliHello, replayDirectV1TransferNegotiation } = await import('./direct-cli-hello-replay.mjs');
          const compare = frame.role === 'direct_cli_hello_compare' ? replayDirectCliHello : replayDirectV1TransferNegotiation;
          await send(compare(frame));
        } else {
          const { replayDirectV3QueryRequest, replayDirectV3QueryReply } = await import('./direct-v3-query-request-replay.mjs');
          const compare = frame.role === 'direct_v3_query_request_compare' ? replayDirectV3QueryRequest : replayDirectV3QueryReply;
          await send(await compare(frame, context));
        }
        return;
      }
      case 'direct_v1_raw_response_compare':
      case 'direct_v1_extraction_compare': {
        const { replayDirectV1RawResponse, replayDirectV1Extraction } = await import('./direct-v1-raw-response-replay.mjs');
        const replay = frame.role === 'direct_v1_extraction_compare' ? replayDirectV1Extraction : replayDirectV1RawResponse;
        const verdict = await replay(frame, receive);
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid native raw response close');
        }
        await send(verdict);
        return;
      }
      case 'direct_kotlin_raw_snapshot_compare': {
        const pin = kotlinDirectFixture.get(frame.format);
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || pin === undefined) {
          throw Error('invalid synthetic raw snapshot request');
        }
        const { verifyRawSnapshot } = await import('./raw-snapshot-replay.mjs');
        const rawSnapshot = await verifyRawSnapshot(
          { ...pin, format: frame.format, binding: kotlinDirectBinding }, receive,
        );
        await send({ rawSnapshot });
        break;
      }
      case 'direct_generated_file_commit': {
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'input')) {
          throw Error('invalid generated-file commit request');
        }
        const { planAndroidGeneratedFileCommit } = await import('../../operations/android-generated-file-commit.js');
        await send({ action: planAndroidGeneratedFileCommit(frame.input) });
        break;
      }
      case 'direct_generated_file_receipt': {
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'input')) {
          throw Error('invalid generated-file receipt request');
        }
        const { renderAndroidGeneratedFileReceipt } = await import('../../operations/android-generated-file-receipt.js');
        const receipt = renderAndroidGeneratedFileReceipt(frame.input);
        await send({
          receiptBytes: Buffer.byteLength(receipt, 'utf8'),
          receiptSha256: createHash('sha256').update(receipt, 'utf8').digest('hex'),
        });
        break;
      }
      case 'direct_scoped_note_stage': {
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'input')) {
          throw Error('invalid scoped note stage request');
        }
        const { readScopedNotePlan, scopedNoteStageDigest } = await import('./scoped-note-stream.mjs');
        const scoped = await readScopedNotePlan(frame.input, receive);
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid scoped note stage close');
        }
        await send(scopedNoteStageDigest(scoped));
        return;
      }
      case 'direct_generated_path_admission': {
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'input')) {
          throw Error('invalid generated path admission request');
        }
        const { compareGeneratedPathAdmission } = await import('./generated-path-admission.mjs');
        const verdict = await compareGeneratedPathAdmission(frame.input, receive);
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid generated path admission close');
        }
        await send(verdict);
        return;
      }
      case 'direct_generated_file_stage': {
        if (frame.version !== 1 || Object.keys(frame).length !== 3 || !Object.hasOwn(frame, 'input')) {
          throw Error('invalid generated file stage request');
        }
        const { replayGeneratedFileStage } = await import('./generated-file-stage-replay.mjs');
        const digest = await replayGeneratedFileStage(frame.input, receive);
        const close = await receive();
        if (Object.keys(close).length !== 1 || close.close !== true || !(await lines.next()).done) {
          throw Error('invalid generated file stage close');
        }
        await send(digest);
        return;
      }
      case 'mcp_export_result_replay':
        await send(await replayExportResult(frame));
        break;
      default:
        throw Error('invalid native role');
    }
    const close = await receive();
    if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
  } finally {
    await lines.return();
  }
}

run().catch(() => { process.exitCode = 1; });
