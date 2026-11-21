import { deriveFreshAppleV8Index, deriveFreshFinalizedPartialAppleV8Index } from './agent-data-fresh-v8-index.js';
import type { FreshAppleV8Index } from './agent-data-fresh-v8-index.js';
import { deriveFreshAppleV8MalformedIndex } from './agent-data-fresh-v8-fallback.js';
import type { FreshAppleV8MalformedIndex } from './agent-data-fresh-v8-fallback.js';
import { completeAgentDataUploadReceipt, verifyCompleteAgentDataUpload, verifyFreshFinalizedPartialUpload } from './agent-data-ingest-replay.js';
import type { CompleteIngestReplayPorts, CompleteReplayManifest, CompleteReplaySnapshot } from './agent-data-ingest-replay.js';

export interface CompleteIngestFreshReadPorts extends Omit<CompleteIngestReplayPorts, 'promoteCompleteReplay'> {
  readVerifiedArtifact(manifest: CompleteReplayManifest): Promise<Uint8Array>;
  hashIndexInput(bytes: Uint8Array): Promise<string>;
}

export interface CompleteIngestFreshPorts<Index = FreshAppleV8Index> extends CompleteIngestFreshReadPorts {
  promoteCompleteFresh(manifest: CompleteReplayManifest, index: Index): Promise<CompleteReplaySnapshot>;
}

/** Derive a typed index from the single verified artifact held by the native owner. */
export async function prepareFreshCompleteAppleV8Upload(ports: CompleteIngestFreshReadPorts) {
  const manifest = Object.freeze(await verifyCompleteAgentDataUpload(ports));
  const payload = await ports.readVerifiedArtifact(manifest);
  const index = await deriveFreshAppleV8Index(payload, manifest, bytes => ports.hashIndexInput(bytes),
    () => ports.yieldToHost());
  return { manifest, index };
}

export async function prepareFreshFinalizedPartialAppleV8Upload(ports: CompleteIngestFreshReadPorts) {
  const manifest = Object.freeze(await verifyFreshFinalizedPartialUpload(ports));
  const payload = await ports.readVerifiedArtifact(manifest);
  const index = await deriveFreshFinalizedPartialAppleV8Index(payload, manifest, bytes => ports.hashIndexInput(bytes),
    () => ports.yieldToHost());
  return { manifest, index };
}

/** The native owner initializes a new isolated database before invoking this private operation. */
export async function ingestFreshCompleteAppleV8Upload(ports: CompleteIngestFreshPorts) {
  const { manifest, index } = await prepareFreshCompleteAppleV8Upload(ports);
  const partition = await ports.promoteCompleteFresh(manifest, index);
  return completeAgentDataUploadReceipt(manifest, partition);
}

/** Malformed JSON replay is selected only by a separately admitted test host. */
export async function ingestFreshCompleteAppleV8MalformedUpload(
  ports: CompleteIngestFreshPorts<FreshAppleV8MalformedIndex>,
) {
  const manifest = Object.freeze(await verifyCompleteAgentDataUpload(ports));
  const payload = await ports.readVerifiedArtifact(manifest);
  const index = await deriveFreshAppleV8MalformedIndex(payload, manifest,
    bytes => ports.hashIndexInput(bytes), () => ports.yieldToHost());
  const partition = await ports.promoteCompleteFresh(manifest, index);
  return completeAgentDataUploadReceipt(manifest, partition);
}
