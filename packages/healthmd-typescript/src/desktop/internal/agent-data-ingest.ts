import {
  completeAgentDataUploadReceipt, completePreviouslyIndexedAgentDataReceipt, verifyCompleteAgentDataUpload,
  type CompleteIngestReplayPorts,
  type CompleteReplayManifest, type CompleteReplaySnapshot,
} from "../../operations/agent-data-ingest-replay.js";
import { writeDesktopJson, type DesktopOutput } from "../json.js";

type NativeReplaySettlement =
  | Readonly<{ outcome: "committed"; snapshot: CompleteReplaySnapshot }>
  | Readonly<{ outcome: "rolled_back" }>
  | Readonly<{ outcome: "unknown" }>;

export interface NativeAgentDataIngestReplayLease extends Omit<CompleteIngestReplayPorts, "promoteCompleteReplay"> {
  readonly promote: (manifest: CompleteReplayManifest) => Promise<NativeReplaySettlement>;
  readonly close: () => Promise<void>;
}

/** Native authority over one physically held, already indexed SQLite revision. */
export interface NativeAgentDataIngestReplayCapability {
  readonly role: "private_local_agent_data_sqlite_ingest_replay" |
    "private_local_agent_data_sqlite_ingest_complete_over_partial";
  /** Native admission binds the ordinary CLI paths and consumes this lease once. */
  readonly take: () => Promise<NativeAgentDataIngestReplayLease>;
}

const unavailable = "healthmd: private native Agent Data ingest replay unavailable\n";
const uncertain = "healthmd: private native Agent Data ingest replay outcome unknown\n";

function descriptors(value: unknown) {
  if (typeof value !== "object" || value === null || !Object.isFrozen(value)) throw Error();
  return Object.getOwnPropertyDescriptors(value);
}

function classifySettlement(
  value: NativeReplaySettlement, manifest: CompleteReplayManifest, expectsPartial: boolean,
) {
  const fields = descriptors(value);
  const outcome: unknown = fields.outcome?.value;
  if (outcome === "rolled_back" || outcome === "unknown") {
    if (Reflect.ownKeys(fields).length !== 1) throw Error();
    return { outcome } as const;
  }
  if (outcome !== "committed" || Reflect.ownKeys(fields).length !== 2) throw Error();
  const fact = descriptors(fields.snapshot?.value);
  if (Reflect.ownKeys(fact).length !== 5 || fact.ownerDate?.value !== manifest.ownerDate ||
      fact.revisionId?.value !== manifest.sha256 || fact.byteCountDecimal?.value !== manifest.byteCountDecimal ||
      fact.completeRevisionPresent?.value !== true || fact.partialRevisionPresent?.value !== expectsPartial) throw Error();
  const snapshot: CompleteReplaySnapshot = {
    ownerDate: manifest.ownerDate, revisionId: manifest.sha256, byteCountDecimal: manifest.byteCountDecimal,
    completeRevisionPresent: true, partialRevisionPresent: expectsPartial,
  };
  const document = expectsPartial
    ? completePreviouslyIndexedAgentDataReceipt(manifest, snapshot)
    : completeAgentDataUploadReceipt(manifest, snapshot);
  return { outcome, document } as const;
}

const knownIngestFailure = {
  command: "healthmd data ingest",
  error: "data_ingest_failed",
  help_command: "healthmd data ingest --help",
  message: "the Agent Data ingest could not be completed",
  next_actions: [
    { action: "Verify that every path is absolute and points at the intended store and upload files; rejected upload receipts are protocol outcomes, not failures." },
    { command: "healthmd data", description: "List the local Agent Data store commands." },
    { command: "healthmd data ingest --help", description: "Review accepted arguments and examples." },
  ],
  schema: "healthmd.cli_error",
  schema_version: 1,
  status: "failure",
};

export async function runBoundAgentDataIngestReplay(value: unknown, output: DesktopOutput): Promise<0 | 1> {
  let writeRequested = false;
  let result: ReturnType<typeof classifySettlement>;
  try {
    const marker = descriptors(value);
    const take: unknown = marker.take?.value;
    const role: unknown = marker.role?.value;
    const expectsPartial = role === "private_local_agent_data_sqlite_ingest_complete_over_partial";
    if (Reflect.ownKeys(marker).length !== 2 ||
        (!expectsPartial && role !== "private_local_agent_data_sqlite_ingest_replay") ||
        typeof take !== "function") throw Error();
    const lease: NativeAgentDataIngestReplayLease = await Reflect.apply(take, value, []);
    try {
      const manifest = await verifyCompleteAgentDataUpload(lease);
      writeRequested = true;
      result = classifySettlement(await lease.promote(manifest), manifest, expectsPartial);
    } finally {
      await lease.close();
    }
  } catch {
    output.stderr.write(writeRequested ? uncertain : unavailable);
    return 1;
  }
  switch (result.outcome) {
    case "committed":
      writeDesktopJson(result.document, output);
      return 0;
    case "rolled_back":
      writeDesktopJson(knownIngestFailure, output);
      return 1;
    case "unknown":
      output.stderr.write(uncertain);
      return 1;
  }
}
