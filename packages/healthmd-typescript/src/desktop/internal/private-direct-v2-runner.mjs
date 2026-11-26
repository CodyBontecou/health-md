import { createHash } from 'node:crypto';
import { decodeUtf8 } from '../../encoding/utf8.js';
import { waitForActiveDirectSource } from '../../operations/direct-wake-window.js';
import { renderDirectPairingReceipt } from '../../operations/direct-pairing-receipt.js';
import { planDirectRecovery } from '../../operations/direct-recovery.js';
import { matchesDirectV2PartitionDisposition } from '../../protocol/direct-v2-partition-admission.js';
import { receiveDirectV2TransferConnection } from '../../protocol/direct-v2-transfer-connection.js';
import { decodePrivateBase64, readPrivateJsonFrames } from './private-json-frames.mjs';

const maximumBytes = 2 * 1024 * 1024;
const maximumLineBytes = 4 * Math.ceil(maximumBytes / 3) + 256;
const failure = 'Private Direct v2 desktop runner unavailable.\n';

function decodeBytes(value) {
  return decodePrivateBase64(value, maximumBytes);
}

function writeFrame(value) {
  const frame = JSON.stringify(value) + '\n';
  return new Promise((resolve, reject) => {
    process.stdout.write(frame, error => error ? reject(error) : resolve());
  });
}

async function runWake(wake, receive) {
  if (!wake || !['ios', 'android', 'unknown'].includes(wake.platform) ||
      typeof wake.requestWake !== 'boolean' || !Number.isSafeInteger(wake.timeoutSeconds) ||
      wake.timeoutSeconds < 1 || wake.timeoutSeconds > 3600 || Object.keys(wake).length !== 3) {
    throw new Error('invalid native wake request');
  }
  const call = async (method, fields = {}) => {
    await writeFrame({ method, ...fields });
    return (await receive()).value;
  };
  const result = await waitForActiveDirectSource(wake.timeoutSeconds, wake.requestWake, {
    async open() {
      return {
        platform: wake.platform,
        async readiness(timeoutMillis) {
          const kind = await call('readiness', { timeoutMillis });
          if (!['ready', 'unreachable', 'inactive', 'attempt_timed_out'].includes(kind)) {
            throw new Error('invalid native readiness');
          }
          return { kind };
        },
        async requestEnrolledWake() {
          const value = await call('requestWake');
          if (value !== 'attempted' && value !== 'skipped') throw new Error('invalid wake result');
          return value;
        },
        close() {},
      };
    },
    async monotonicMillis() {
      const value = await call('clock');
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('invalid native clock');
      return value;
    },
    async cancelled() {
      const value = await call('cancelled');
      if (typeof value !== 'boolean') throw new Error('invalid native cancellation status');
      return value;
    },
    async waitUntil(millis) {
      const value = await call('waitUntil', { millis });
      if (value !== 'elapsed') throw new Error('invalid native wait result');
      return value;
    },
    async progress(event) { await call('progress', event); },
  });
  await writeFrame({ outcome: result.kind });
}

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) {
    throw new Error('native permission boundary required');
  }
  const frames = readPrivateJsonFrames(process.stdin, maximumLineBytes);
  const receive = async () => {
    const next = await frames.next();
    if (next.done || !next.value || typeof next.value !== 'object' || Array.isArray(next.value)) {
      throw new Error('missing native frame');
    }
    return next.value;
  };
  const call = async (method, bytes = new Uint8Array(), compareGeneratedCommit) => {
    if (bytes.length > maximumBytes) throw new Error('oversized outbound frame');
    await writeFrame({ method, bytes: Buffer.from(bytes).toString('base64') });
    for (;;) {
      const reply = await receive();
      if (reply.ok === true) return reply;
      const hasScoped = Object.hasOwn(reply, 'scopedNotePlan');
      if (!compareGeneratedCommit || !Object.hasOwn(reply, 'generatedCommitComparison') ||
          Object.keys(reply).length !== (hasScoped ? 2 : 1) ||
          (hasScoped && method !== 'finalizeScopedCompared')) throw new Error('native operation refused');
      await writeFrame(await compareGeneratedCommit(reply.generatedCommitComparison, reply.scopedNotePlan));
    }
  };
  const checkDestination = async (operation, bytes, binding) => {
    if (binding === undefined) return;
    const { admitsDirectV2Destination } = await import('../../operations/direct-v2-destination-identity.js');
    const { facts, generatedCommitComparison, scopedNoteStageComparison } = await call('destinationAdmission', bytes);
    if (!admitsDirectV2Destination(operation, binding, facts)) throw Error('native destination binding differs');
    return { compare: generatedCommitComparison === true, compareScoped: scopedNoteStageComparison === true };
  };

  try {
    const probe = await receive();
    if (Object.keys(probe).length !== 1 || probe.probe !== 1) {
      throw new Error('unsupported native startup probe');
    }
    createHash('sha256').digest();
    await writeFrame({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
    const initial = await receive();
    const hasConfirmationState = Object.hasOwn(initial, 'awaitingPeerConfirmation');
    if (initial.version !== 1 || Object.keys(initial).length !== (hasConfirmationState ? 3 : 2) ||
        (hasConfirmationState && (typeof initial.awaitingPeerConfirmation !== 'boolean' || !Object.hasOwn(initial, 'request')))) {
      throw new Error('unsupported native runner request');
    }
    if (Object.hasOwn(initial, 'wake')) {
      await runWake(initial.wake, receive);
      return;
    }
    if (Object.hasOwn(initial, 'pairing')) {
      await writeFrame({ receipt: renderDirectPairingReceipt(initial.pairing) });
      return;
    }
    if (Object.hasOwn(initial, 'recoveryState')) {
      await writeFrame({ action: planDirectRecovery(initial.recoveryState) });
      return;
    }
    if (Object.hasOwn(initial, 'rawSnapshot')) {
      const { verifyRawSnapshot } = await import('./raw-snapshot-replay.mjs');
      await writeFrame({ rawSnapshot: await verifyRawSnapshot(initial.rawSnapshot, receive) });
      return;
    }
    if (Object.hasOwn(initial, 'generatedFileReceipt')) {
      const { renderAndroidGeneratedFileReceipt } = await import('../../operations/android-generated-file-receipt.js');
      await writeFrame({ receipt: renderAndroidGeneratedFileReceipt(initial.generatedFileReceipt) });
      return;
    }
    if (Object.hasOwn(initial, 'generatedScopedFrontmatter') || Object.hasOwn(initial, 'generatedScopedSections') ||
        Object.hasOwn(initial, 'generatedScopedNoteStream')) {
      const { readScopedNotePlan, scopedNoteStageDigest } = await import('./scoped-note-stream.mjs');
      let scoped;
      if (Object.hasOwn(initial, 'generatedScopedNoteStream')) {
        scoped = await readScopedNotePlan(initial.generatedScopedNoteStream, receive);
        if (!(await frames.next()).done) throw Error('unexpected scoped note trailing frame');
      } else if (Object.hasOwn(initial, 'generatedScopedSections')) {
        scoped = { kind: 'sections', plan: initial.generatedScopedSections };
      } else {
        scoped = { kind: 'frontmatter', plan: initial.generatedScopedFrontmatter };
      }
      await writeFrame(scopedNoteStageDigest(scoped));
      return;
    }
    if (Object.hasOwn(initial, 'generatedFileStage')) {
      const { replayGeneratedFileStage } = await import('./generated-file-stage-replay.mjs');
      await writeFrame(await replayGeneratedFileStage(initial.generatedFileStage, receive));
      return;
    }
    if (Object.hasOwn(initial, 'generatedFileCommit')) {
      const { planAndroidGeneratedFileCommit } = await import('../../operations/android-generated-file-commit.js');
      await writeFrame({ action: planAndroidGeneratedFileCommit(initial.generatedFileCommit) });
      return;
    }
    const requestBytes = decodeBytes(initial.request);
    const outcome = await receiveDirectV2TransferConnection(requestBytes, {
      yieldToHost: async () => {},
      sha256: async bytes => createHash('sha256').update(bytes).digest('hex'),
      async receive() {
        const reply = await call('receive');
        if (reply.eof === true) return undefined;
        if (reply.kind === 'idle') return { kind: 'idle' };
        if (reply.kind !== 'control' && reply.kind !== 'chunk') throw new Error('invalid native frame kind');
        if (reply.finalizationInventory !== undefined &&
            (reply.finalizationInventory !== true || reply.kind !== 'control')) throw Error('invalid inventory capability');
        if (reply.generatedCommitInventory !== undefined &&
            (reply.generatedCommitInventory !== true || reply.finalizationInventory !== true ||
              reply.destinationAdmission !== true || reply.kind !== 'control')) throw Error('invalid commit inventory capability');
        if (reply.manifestAdmission !== undefined &&
            (reply.manifestAdmission !== true || reply.kind !== 'control')) throw Error('invalid manifest capability');
        if (reply.sessionAdmission !== undefined &&
            (reply.sessionAdmission !== true || reply.kind !== 'control')) throw Error('invalid session capability');
        if (reply.exportAcceptance !== undefined &&
            (reply.exportAcceptance !== true || reply.kind !== 'control')) throw Error('invalid acceptance capability');
        if (reply.destinationAdmission !== undefined &&
            (reply.destinationAdmission !== true || reply.kind !== 'control')) throw Error('invalid destination capability');
        return { kind: reply.kind, bytes: decodeBytes(reply.bytes), finalizationInventory: reply.finalizationInventory,
          generatedCommitInventory: reply.generatedCommitInventory,
          manifestAdmission: reply.manifestAdmission, sessionAdmission: reply.sessionAdmission, exportAcceptance: reply.exportAcceptance,
          destinationAdmission: reply.destinationAdmission };
      },
      async cancellationRequested() {
        const { requested } = await call('cancellationRequested');
        if (typeof requested !== 'boolean') throw new Error('invalid native cancellation status');
        return requested;
      },
      async prepare(bytes) {
        const reply = await call('prepare', bytes);
        const { disposition } = reply;
        if (disposition !== 'needed' && disposition !== 'already_committed') {
          throw new Error('invalid native disposition');
        }
        if (Object.hasOwn(reply, 'partitionAdmission') &&
            !matchesDirectV2PartitionDisposition(reply.partitionAdmission, disposition)) {
          throw new Error('native partition admission differs');
        }
        return disposition;
      },
      async finalize(bytes, binding, inventory) {
        const { compare, compareScoped } = await checkDestination('finalize', bytes, binding) ?? {};
        const compared = new Set();
        let reply;
        if (compare) {
          if (inventory === undefined) throw Error('missing generated inventory');
          const { compareAndroidGeneratedFileCommit } = await import('../../operations/android-generated-file-commit.js');
          reply = await call(compareScoped ? 'finalizeScopedCompared' : 'finalizeCompared', bytes, async (facts, header) => {
            const decision = compareAndroidGeneratedFileCommit(facts, inventory.artifacts, compared);
            if (header === undefined) return decision;
            if (decision.action !== 'install_stage') throw new Error('unexpected scoped stage');
            const { readScopedNotePlan, scopedNoteStageDigest } = await import('./scoped-note-stream.mjs');
            const stage = scopedNoteStageDigest(await readScopedNotePlan(header, receive));
            if (stage.stageSha256 !== facts.afterSha256) throw new Error('native scoped stage differs');
            return { ...decision, ...stage };
          });
        } else {
          reply = await call('finalize', bytes);
        }
        if (inventory?.requireGeneratedCommits || Object.hasOwn(reply, 'generatedFileCommits')) {
          const { matchesAndroidGeneratedFileCommits } = await import('../../operations/android-generated-file-commit.js');
          const published = reply.publishedFinalization;
          const commits = reply.generatedFileCommits;
          if (binding === undefined || inventory === undefined ||
              (inventory.requireGeneratedCommits && !Array.isArray(published?.skippedArtifacts)) ||
              !matchesAndroidGeneratedFileCommits(
                commits, published?.skipped, inventory.artifacts, published?.skippedArtifacts,
              ) || (compare && (commits.rows.length !== compared.size || commits.rows.some(row => !compared.has(row.artifact))))) {
            throw Error('native generated file commits differ');
          }
        }
        const acknowledgement = decodeBytes(reply.acknowledgement);
        return Object.hasOwn(reply, 'publishedFinalization')
          ? { acknowledgement, publishedFinalization: reply.publishedFinalization }
          : acknowledgement;
      },
      async send(bytes) { await call('send', bytes); },
      async cancelAcknowledged(bytes) {
        const reply = await call('cancelAcknowledged', bytes);
        if (Object.hasOwn(reply, 'exportTerminal')) return { exportTerminal: reply.exportTerminal };
      },
      async recordProgress(bytes) {
        const reply = await call('recordProgress', bytes);
        if (Object.hasOwn(reply, 'exportControl')) return { exportControl: reply.exportControl };
      },
      async acceptExport(bytes) { await call('acceptExport', bytes); },
      async readExportAcceptance(bytes) { return (await call('exportAcceptance', bytes)).facts; },
      async recordRejection(bytes) {
        const reply = await call('recordRejection', bytes);
        if (Object.hasOwn(reply, 'exportControl')) return { exportControl: reply.exportControl };
      },
      async admitSession(bytes, checkAdmission) {
        if (checkAdmission) {
          const { admitDirectV2LiveSession } = await import('./direct-v2-session-binding-replay.mjs');
          const { facts } = await call('sessionAdmission', bytes);
          if (!await admitDirectV2LiveSession(facts, decodeUtf8(requestBytes))) throw Error('native session admission differs');
        }
        const { generatedPathPages } = await call('admitSession', bytes);
        if (generatedPathPages !== undefined && generatedPathPages !== true) throw Error('invalid path capability');
        return generatedPathPages;
      },
      async readGeneratedPathPage(offset) {
        const cursor = Buffer.alloc(4);
        cursor.writeUInt32BE(offset);
        return (await call('generatedPathPage', cursor)).paths;
      },
      async readFinalizationInventoryPage(offset) {
        const cursor = Buffer.alloc(4);
        cursor.writeUInt32BE(offset);
        return (await call('finalizationInventoryPage', cursor)).page;
      },
      async storeManifest(bytes, checkAdmission, binding) {
        if (checkAdmission) {
          const { admitDirectV2ManifestAfterPathAdmission } = await import('./direct-v2-manifest-admission-replay.mjs');
          const { facts } = await call('manifestAdmission', bytes);
          if (!admitDirectV2ManifestAfterPathAdmission(facts)) throw Error('native manifest admission differs');
        }
        await checkDestination('manifest', bytes, binding);
        await call('storeManifest', bytes);
      },
      async append(bytes) {
        const reply = await call('append', bytes);
        if (Object.hasOwn(reply, 'chunkAppend')) return { chunkAppend: reply.chunkAppend };
      },
      async commit(bytes) {
        const reply = await call('commit', bytes);
        if (Object.hasOwn(reply, 'partitionCommit')) return { partitionCommit: reply.partitionCommit };
      },
      async confirm(bytes) {
        const reply = await call('confirm', bytes);
        if (Object.hasOwn(reply, 'exportTerminal')) return { exportTerminal: reply.exportTerminal };
      },
    }, initial.awaitingPeerConfirmation);
    await writeFrame({ outcome });
  } finally {
    await frames.return();
  }
}

try {
  await run();
} catch {
  process.stderr.write(failure);
  process.exitCode = 2;
}
