import { parseAgentDataGrantInstant, formatAgentDataUtcInstant } from "../../domain/agent-data-time.js";
import { exactScalars } from "../../encoding/numbers.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { losslessJson } from "../../encoding/json.js";
import { serializeDesktopJson, writeDesktopJson, type DesktopOutput } from "../json.js";
import { dataFields } from "./native-query.js";
import { renderDocumentPresentation } from "./document-presentation.js";

interface NativeDirectJobStatus<Version extends 1 | 2> {
  readonly schema: `healthmd.native_direct_v${Version}_job_status`;
  readonly schemaVersion: 1;
  /** Native binds the entire argument vector and performs the local read itself. */
  readonly argv: readonly string[];
  readonly jobId: string;
  readBoundJobStatus(): Promise<unknown>;
}

export type NativeDirectV1JobStatus = NativeDirectJobStatus<1>;
export type NativeDirectV2JobStatus = NativeDirectJobStatus<2>;

const stateMessages = {
  queued: "Direct export is queued.",
  connecting: "Waiting for the paired source to connect.",
  sent: "The direct export request was sent.",
  accepted: "The paired source accepted the direct export.",
  preparing: "The paired source is preparing the direct export.",
  transferring: "Direct export transfer is in progress.",
  paused: "Direct export is paused and can be resumed.",
  awaiting_peer_acknowledgement: "Direct export is awaiting source acknowledgement.",
  cancellation_pending: "Direct export cancellation is pending acknowledgement.",
  completed: "Direct export completed.",
  failed: "Direct export failed.",
  cancelled: "Direct export was cancelled.",
} as const;
type State = keyof typeof stateMessages;
const nonResumable: ReadonlySet<State> = new Set(["cancellation_pending", "completed", "failed", "cancelled"]);
const failureReasons = new Set(["unsupported_peer", "invalid_request", "healthkit_unavailable",
  "healthkit_not_authorized", "protected_data_unavailable", "export_limit_reached",
  "request_in_progress", "cancelled", "internal_failure"]);
const products = new Set(["android_provider_native_snapshot_v1", "generated_files_v1", "android_daily_records_v1"]);
const v2FailureCodes = new Set(["incompatible_protocol", "authentication_failed", "trust_missing", "unsupported_product",
  "unsupported_schema", "unsupported_provider", "invalid_request", "clock_skew", "permission_required", "device_locked",
  "source_unavailable", "busy", "quota_exhausted", "staging_failed", "validation_failed", "spool_missing_restart_required",
  "transfer_failed", "destination_changed", "destination_commit_failed", "cancelled", "job_expired", "internal_failure"]);
const v2FailurePhases = new Set(["preparing", "reading", "validating", "transferring", "awaiting_final_acknowledgement",
  "completed"]);
const commonFields = ["jobId", "state", "createdAt", "updatedAt", "expiresAt", "committedPartitions", "committedBytes",
  "destinationPath"] as const;
const v1Fields = [...commonFields, "sessionId", "processedDays", "totalDays", "failureReason"] as const;
const v2Fields = [...commonFields, "productId", "failure"] as const;
const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function invalid(): never { throw Error("Invalid native job view."); }

function count(value: unknown, maximum: bigint): number {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,10})$/u.test(value)) return invalid();
  const parsed = exactScalars.parseI64(value);
  if (parsed === undefined || parsed > maximum) return invalid();
  return Number(parsed);
}

function instant(value: unknown) {
  if (typeof value !== "string" || value.length > 40) return invalid();
  const parsed = parseAgentDataGrantInstant(value);
  if (!parsed || formatAgentDataUtcInstant(parsed) !== value) return invalid();
  const fraction = String(Math.floor(parsed.nanos % 1_000_000_000 / 1_000_000)).padStart(3, "0");
  const secondsText = value.replace(/\.[0-9]+Z$/u, "Z");
  return { ...parsed, secondsText, millis: secondsText.slice(0, -1) + "." + fraction + "Z" };
}

function common(view: Record<string, unknown>, jobId: string, version: 1 | 2) {
  if (view.jobId !== jobId || typeof view.state !== "string" || !Object.hasOwn(stateMessages, view.state)) return invalid();
  const state = view.state as State;
  const created = instant(view.createdAt), updated = instant(view.updatedAt), expires = instant(view.expiresAt);
  if (updated.seconds < created.seconds || (updated.seconds === created.seconds && updated.nanos < created.nanos) ||
      expires.seconds !== created.seconds + 604_800n || expires.nanos !== created.nanos % 1_000_000_000) return invalid();
  const precision = version === 1 ? "millis" : "secondsText";
  return {
    job_id: jobId, status: state, message: stateMessages[state], resumable: !nonResumable.has(state),
    created_at: created[precision], updated_at: updated[precision], expires_at: expires[precision],
    committed_partitions: count(view.committedPartitions, 16_384n), committed_bytes: count(view.committedBytes, 68_719_476_736n),
  };
}

function projectV1(view: Record<string, unknown>, jobId: string) {
  const session = view.sessionId;
  if (session !== null && (typeof session !== "string" || !canonicalUuid.test(session) || session === jobId)) return invalid();
  const processed = count(view.processedDays, 36_600n);
  const total = view.totalDays === null ? undefined : count(view.totalDays, 36_600n);
  if (total !== undefined && total < processed) return invalid();
  const destination = view.destinationPath;
  if (destination !== null) {
    if (typeof destination !== "string" || destination.length > 1_048_576) return invalid();
    const bytes = encodeUtf8(destination);
    if (!bytes || bytes.length > 1_048_576) return invalid();
  }
  const reason = view.failureReason;
  if (reason !== null && (typeof reason !== "string" || !failureReasons.has(reason))) return invalid();

  return {
    ...common(view, jobId, 1), processed_days: processed, total_days: total,
    session_id: session ?? undefined, destination_path: destination ?? undefined,
    failure: reason === null ? undefined : { reason, message: "The iPhone export failed." },
  };
}

function projectV2(view: Record<string, unknown>, jobId: string) {
  const productId = view.productId;
  if (jobId === "00000000-0000-0000-0000-000000000000" ||
      typeof productId !== "string" || !products.has(productId)) return invalid();
  const destination = view.destinationPath;
  if (productId === "generated_files_v1") {
    if (typeof destination !== "string" || destination.length === 0 || destination.length > 32_767 ||
        /[\u0000-\u001f\u007f-\u009f]/u.test(destination)) return invalid();
    const bytes = encodeUtf8(destination);
    if (!bytes || bytes.length > 32_767) return invalid();
  } else if (destination !== null) return invalid();

  let failure = null;
  if (view.failure !== null) {
    const fields = dataFields(view.failure, ["jobId", "code", "phase", "retryable"]);
    if ((fields.jobId !== null && fields.jobId !== jobId) || typeof fields.code !== "string" ||
        !v2FailureCodes.has(fields.code) || typeof fields.phase !== "string" ||
        !v2FailurePhases.has(fields.phase) || typeof fields.retryable !== "boolean") return invalid();
    failure = {
      job_id: fields.jobId, code: fields.code, phase: fields.phase, retryable: fields.retryable,
      public_message: "The Android export failed.", details: {},
    };
  }

  return {
    ...common(view, jobId, 2), application_protocol_version: 2, platform: "android",
    product_id: productId, destination_path: destination, failure,
  };
}

export async function runBoundDirectJobStatus(
  version: 1 | 2,
  binding: PropertyDescriptor, argv: readonly string[], jobId: string, output: DesktopOutput, human: boolean,
): Promise<0 | 1> {
  try {
    if (!Object.hasOwn(binding, "value")) return invalid();
    const owner = binding.value;
    const fields = dataFields(owner, ["schema", "schemaVersion", "argv", "jobId", "readBoundJobStatus"]);
    const expected = fields.argv;
    if (!Object.isFrozen(owner) || fields.schema !== `healthmd.native_direct_v${version}_job_status` ||
        fields.schemaVersion !== 1 || fields.jobId !== jobId || typeof fields.readBoundJobStatus !== "function" ||
        !Array.isArray(expected) || !Object.isFrozen(expected) || expected.length !== argv.length) return invalid();
    for (const [index, token] of argv.entries()) {
      const element = Object.getOwnPropertyDescriptor(expected, index);
      if (!element || !Object.hasOwn(element, "value") || element.value !== token) return invalid();
    }
    const reply: unknown = await Reflect.apply(fields.readBoundJobStatus, owner, []);
    const document = version === 1
      ? projectV1(dataFields(reply, v1Fields), jobId)
      : projectV2(dataFields(reply, v2Fields), jobId);
    if (human) {
      const bytes = encodeUtf8(serializeDesktopJson(document))!;
      const parsed = await losslessJson.parse(bytes, { maximumBytes: bytes.length, yieldToHost: async () => {} });
      if (!parsed.ok) return invalid();
      output.stdout.write(renderDocumentPresentation(parsed.value, output.presentation));
    } else writeDesktopJson(document, output);
    return 0;
  } catch {
    output.stderr.write("healthmd: private native job status unavailable\n");
    return 1;
  }
}
