import {
  runBoundDirectJobStatus, type NativeDirectV1JobStatus, type NativeDirectV2JobStatus,
} from "./direct-job-status.js";
import { runBoundDirectSourceStatus, type NativeDirectSourceStatus } from "./direct-source-status.js";
import { runBoundDirectCancellation, type NativeDirectCancellation } from "./direct-cancel.js";
import { runBoundDirectResume, type NativeDirectResume } from "./direct-resume.js";
import { runExportExtractPreflight } from "./export-extract-preflight.js";
import { runJobCommandPreflight } from "./job-command-preflight.js";
import { runDesktopGroupDiscovery } from "./group-discovery.js";
import { runCodexSetupPreflight } from "./codex-setup-preflight.js";
import { runAgentDataServePreflight } from "./agent-data-serve-preflight.js";
import { runAgentDataWritePreflight } from "./agent-data-write-preflight.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { runDesktopDirectCommand } from "./direct-command-host.js";
import type { NativeDirectTrustResult } from "./direct-trust-result.js";
import type { NativePairedSourcesPort, NativeUnorderedPairedSourcesPort } from "../../operations/direct-devices.types.js";
import type { DesktopOutput } from "../json.js";
import { runDesktopQuery } from "../query-discovery-host.js";
import { offlineHelpText, writeOfflineLeafHelp } from "../offline-help.js";
import { runOfflineSchemaCli } from "../schema-host.js";
import { dataFields } from "./native-query.js";
import type { NativeDesktopQueryCapability } from "./direct-query-dispatch.js";
import {
  generatedAndroidV2StatusJobId, readHostedGeneratedAndroidV2Status, type NativeHostedGeneratedAndroidV2Status,
  rawAndroidV2StatusJobId, readHostedRawAndroidV2Status, type NativeHostedRawAndroidV2Status,
} from "../android-v2-status-conformance.js";
import {
  completedCacheRefusalArgv, refuseBoundCompletedGeneratedCache, type NativeCompletedGeneratedCacheRefusal,
} from "../private-android-completed-cache-refusal.js";
import { readBoundFailedV1JobStatus, type NativeBoundFailedV1JobStatus } from "../legacy-failed-job-status.js";
import {
  failedV1ResumeJobId, refuseBoundFailedV1JobResume, type NativeBoundFailedV1JobResume,
} from "../legacy-failed-job-resume.js";
import {
  replayBoundTerminalV1Cancellation, terminalV1CancelJobId, type NativeTerminalV1CancelReplay,
} from "../legacy-v1-cancel-conformance.js";
import {
  executePrivatePeriodComparisonQuery, type NativeValidatedPeriodComparisonQueryCapability,
} from "../private-ios-v3-period-comparison.js";

import type { NativeAgentDataStdioCapability } from "./agent-data-stdio.js";
import type { NativeHostedDuplicateDirectoryImport } from "../private-agent-data-duplicate-directory-import.js";
import {
  runBoundFirstDirectoryImport, runBoundInvalidOnlyDirectoryRetry, runBoundExcludedOnlyDirectoryRetry,
  type NativeHostedDirectoryImport, type NativeHostedInvalidOnlyDirectoryRetry, type NativeHostedExcludedOnlyDirectoryRetry,
} from "../private-agent-data-first-directory-import.js";
import type { NativeAgentDataIngestReplayCapability } from "./agent-data-ingest.js";

import type { NativeValidatedSleepSessionsQueryCapability } from "../private-ios-v3-sleep-sessions.js";
import type { NativeValidatedWorkoutsQueryCapability } from "../private-ios-v3-workouts.js";
import type { NativeValidatedTrainingAlignmentQueryCapability } from "../private-ios-v3-training-alignment.js";
import type { NativeValidatedTrainingEvidenceQueryCapability } from "../private-ios-v3-training-evidence.js";
import type { NativeValidatedCoverageQueryCapability } from "../private-ios-v3-coverage.js";
import type { NativeValidatedCoverageRejectionCapability } from "../private-ios-v3-query-rejected.js";
import type { NativeValidatedMetricSeriesQueryCapability } from "../private-ios-v3-metric-series.js";

/** Private source-selected pure executor composition; never a caller/native capability. */
export interface DesktopQueryExecutors {
  readonly sleepSessions: (argumentsUtf8: Uint8Array, capability: NativeValidatedSleepSessionsQueryCapability) => Promise<BoundQueryResult>;
  readonly workouts: (argumentsUtf8: Uint8Array, capability: NativeValidatedWorkoutsQueryCapability) => Promise<BoundQueryResult>;
  readonly trainingAlignment: (argumentsUtf8: Uint8Array, capability: NativeValidatedTrainingAlignmentQueryCapability) => Promise<BoundQueryResult>;
  readonly trainingEvidence: (argumentsUtf8: Uint8Array, capability: NativeValidatedTrainingEvidenceQueryCapability) => Promise<BoundQueryResult>;
  readonly coverage: (argumentsUtf8: Uint8Array, capability: NativeValidatedCoverageQueryCapability) => Promise<BoundQueryResult>;
  readonly coverageRejected: (argumentsUtf8: Uint8Array, capability: NativeValidatedCoverageRejectionCapability) => Promise<BoundQueryResult>;
  readonly metricSeries: (argumentsUtf8: Uint8Array, capability: NativeValidatedMetricSeriesQueryCapability) => Promise<BoundQueryResult>;
}

type BoundAgentDataExecutor = (capability: unknown, output: DesktopOutput) => Promise<0 | 1>;

/** Capabilities are supplied by a qualified native host, never argv/env or a fixture loader. */
export interface DesktopCapabilities {
  readonly directQuery?: NativeDesktopQueryCapability;
  readonly directV1JobStatus?: NativeDirectV1JobStatus;
  readonly directSourceStatus?: NativeDirectSourceStatus;
  readonly directCancellation?: NativeDirectCancellation;
  readonly directResume?: NativeDirectResume;
  readonly directTrustResult?: NativeDirectTrustResult;
  readonly directV2JobStatus?: NativeDirectV2JobStatus;
  readonly localAgentDataStdio?: NativeAgentDataStdioCapability;
  readonly localAgentDataIngestReplay?: NativeAgentDataIngestReplayCapability;
  readonly localDuplicateDirectoryImport?: NativeHostedDuplicateDirectoryImport;
  readonly localFirstDirectoryImport?: NativeHostedDirectoryImport;
  readonly localInvalidOnlyDirectoryRetry?: NativeHostedInvalidOnlyDirectoryRetry;
  readonly localExcludedOnlyDirectoryRetry?: NativeHostedExcludedOnlyDirectoryRetry;
  readonly failedV1JobStatus?: NativeBoundFailedV1JobStatus;
  readonly failedV1JobResume?: NativeBoundFailedV1JobResume;
  readonly completedGeneratedCacheRefusal?: NativeCompletedGeneratedCacheRefusal;
  readonly terminalV1CancelReplay?: NativeTerminalV1CancelReplay;
  readonly generatedV2JobStatus?: NativeHostedGeneratedAndroidV2Status;
  readonly rawV2JobStatus?: NativeHostedRawAndroidV2Status;
  readonly pairedSources?: NativePairedSourcesPort;
  readonly unorderedPairedSources?: NativeUnorderedPairedSourcesPort;
  readonly periodComparison?: NativeValidatedPeriodComparisonQueryCapability;
  readonly sleepSessions?: NativeValidatedSleepSessionsQueryCapability;
  readonly workouts?: NativeValidatedWorkoutsQueryCapability;
  readonly trainingAlignment?: NativeValidatedTrainingAlignmentQueryCapability;
  readonly trainingEvidence?: NativeValidatedTrainingEvidenceQueryCapability;
  readonly coverage?: NativeValidatedCoverageQueryCapability | NativeValidatedCoverageRejectionCapability;
  readonly metricSeries?: NativeValidatedMetricSeriesQueryCapability;
}

// The qualified native owner binds this complete argument vector, including transport selectors.
const comparisonArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
  "query", "healthmd_compare_periods", "--arguments",
  JSON.stringify({
    aggregations: [{ kind: "sum", metric_id: "steps" }],
    dates: { range: { end_date: "2026-05-02", start_date: "2026-05-01" }, type: "exact" },
    first: { end_date: "2026-05-01", start_date: "2026-05-01" },
    metrics: { metric_ids: ["steps"], type: "explicit" },
    page: { max_bytes: 65536, max_items: 1 },
    second: { end_date: "2026-05-02", start_date: "2026-05-02" },
  }),
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

async function runBoundPeriodComparison(
  capabilities: DesktopCapabilities, output: DesktopOutput, argumentsUtf8: Uint8Array,
): Promise<0 | 1 | undefined> {
  let result: Awaited<ReturnType<typeof executePrivatePeriodComparisonQuery>>;
  try {
    const binding = Object.getOwnPropertyDescriptor(capabilities, "periodComparison");
    if (binding === undefined) return undefined;
    if (!Object.hasOwn(binding, "value")) throw new Error();
    if (binding.value === undefined) return undefined;
    result = await executePrivatePeriodComparisonQuery(argumentsUtf8, binding.value);
  } catch {
    output.stderr.write("healthmd: private native period comparison query unavailable\n");
    return 1;
  }
  output.stdout.write(result.stdout);
  return result.exitCode;
}

// Exact ordinary native argv captured twice; no general parser or new transport authority.
const sleepSessionsArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
  "query", "healthmd_sleep_sessions", "--arguments",
  JSON.stringify({
    dates: { range: { end_date: "2026-07-02", start_date: "2026-07-01" }, type: "exact" },
    include_naps: false,
    metrics: { metric_ids: ["heart_rate"], type: "explicit" },
    page: { max_bytes: 65536, max_items: 1 },
    sources: { type: "all_available" },
    window: { duration_seconds: 14400, start_offset_seconds: 0 },
  }),
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

const workoutsArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
  "query", "healthmd_workouts", "--arguments",
  JSON.stringify({
    dates: { range: { end_date: "2026-07-02", start_date: "2026-07-02" }, type: "exact" },
    page: { max_bytes: 65536, max_items: 1 },
  }),
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

const metricSeriesArguments = JSON.stringify({
  dates: { range: { end_date: "2026-03-16", start_date: "2026-03-15" }, type: "exact" },
  metrics: { metric_ids: ["steps"], type: "explicit" },
  page: { max_bytes: 262144, max_items: 250 },
  sources: { type: "all_available" },
});

// This is the exact argv from the held native metric-series witness.
const metricSeriesArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-000000000002",
  "query", "healthmd_metric_chart", "--arguments", metricSeriesArguments,
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

const coverageArguments = JSON.stringify({
  dates: { type: "all_available" },
  metrics: { type: "all_available" },
});

const coverageArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-000000000002",
  "query", "healthmd_coverage", "--arguments", coverageArguments,
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

const trainingEvidenceArguments = JSON.stringify({
  dates: { range: { end_date: "2026-05-02", start_date: "2026-05-02" }, type: "exact" },
  metrics: { metric_ids: ["steps"], type: "explicit" },
  page: { max_bytes: 65536, max_items: 1 },
});

// Exact native Summary command. Other argument/transport scopes stay with the incumbent.
const trainingEvidenceArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
  "query", "healthmd_training_evidence", "--arguments", trainingEvidenceArguments,
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

const trainingAlignmentArguments = JSON.stringify({
  dates: { range: { end_date: "2026-07-02", start_date: "2026-07-01" }, type: "exact" },
  include_naps: false,
  page: { max_bytes: 65536, max_items: 1 },
  window: { duration_seconds: 14400, start_offset_seconds: 0 },
  workout_activity: "running",
});

// Exact native two-day lossless command and transport selection.
const trainingAlignmentArgv = [
  "--json", "--port", "0", "--device", "00000000-0000-4000-8000-00000000A002",
  "query", "healthmd_training_alignment", "--arguments", trainingAlignmentArguments,
  "--timeout", "5", "--wake-timeout", "0", "--no-wake",
] as const;

type BoundQueryResult = Readonly<{ stdout: string; stderr: ''; exitCode: 0 | 1 }>;

async function runBoundNativeQuery<Key extends "coverage" | "sleepSessions" | "workouts" | "metricSeries" | "trainingEvidence" | "trainingAlignment">(
  capabilities: DesktopCapabilities, output: DesktopOutput, argumentsUtf8: Uint8Array,
  key: Key,
  execute: (argumentsUtf8: Uint8Array, capability: NonNullable<DesktopCapabilities[Key]>) => Promise<BoundQueryResult>,
  unavailable: string,
): Promise<0 | 1 | undefined> {
  let result: BoundQueryResult;
  try {
    const binding = Object.getOwnPropertyDescriptor(capabilities, key);
    if (binding === undefined) return undefined;
    if (!Object.hasOwn(binding, "value")) throw new Error();
    if (binding.value === undefined) return undefined;
    // Callback loading occurs only after explicit own-data host capability admission.
    result = await execute(argumentsUtf8, binding.value);
  } catch {
    output.stderr.write(unavailable);
    return 1;
  }
  output.stdout.write(result.stdout);
  return result.exitCode;
}

/** The installed executable and the isolated consumer use this same command handler. */
export async function runDesktopCliCore(
  arguments_: readonly string[], output: DesktopOutput, capabilities: DesktopCapabilities,
  executors: DesktopQueryExecutors, agentDataStdio: BoundAgentDataExecutor, agentDataIngest: BoundAgentDataExecutor,
  duplicateDirectoryImport: BoundAgentDataExecutor,
): Promise<0 | 1 | 2> {
  const help = offlineHelpText(arguments_);
  if (help !== undefined) {
    output.stdout.write(help);
    return 0;
  }
  const isTerminal = "isTTY" in output.stdout && output.stdout.isTTY === true;
  if (!isTerminal) {
    const leaf = writeOfflineLeafHelp(arguments_, output);
    if (leaf !== undefined) return leaf;
  }
  const discovery = runDesktopGroupDiscovery(arguments_, output, isTerminal);
  if (discovery !== undefined) return discovery;
  const setup = runCodexSetupPreflight(arguments_, output, isTerminal);
  if (setup !== undefined) return setup;
  const extraction = runExportExtractPreflight(arguments_, output, isTerminal);
  if (extraction !== undefined) return extraction;
  const preflight = runJobCommandPreflight(arguments_, output, isTerminal);
  if (typeof preflight === "number") return preflight;
  if (!isTerminal && arguments_.length === 5 && arguments_[0] === "--json" &&
      arguments_[1] === "cancel" && arguments_[2] === terminalV1CancelJobId &&
      arguments_[3] === "--wake-timeout" && arguments_[4] === "0") {
    let result: Awaited<ReturnType<typeof replayBoundTerminalV1Cancellation>> | undefined;
    try {
      const binding = Object.getOwnPropertyDescriptor(capabilities, "terminalV1CancelReplay");
      if (binding !== undefined) {
        if (!Object.hasOwn(binding, "value")) throw Error();
        if (binding.value !== undefined) result = await replayBoundTerminalV1Cancellation(binding.value);
      }
    } catch {
      output.stderr.write("healthmd: private legacy job cancellation unavailable\n");
      return 1;
    }
    if (result !== undefined) {
      output.stdout.write(result.stdout);
      return result.exitCode;
    }
  }
  if (preflight?.kind === "cancel") {
    const exit = await runBoundDirectCancellation(capabilities, arguments_, preflight.jobId, output, preflight.human);
    if (exit !== undefined) return exit;
  }
  if (!isTerminal && arguments_.length === completedCacheRefusalArgv.length &&
      completedCacheRefusalArgv.every((argument, index) => arguments_[index] === argument)) {
    const binding = Object.getOwnPropertyDescriptor(capabilities, "completedGeneratedCacheRefusal");
    if (binding !== undefined && (!Object.hasOwn(binding, "value") || binding.value !== undefined)) {
      return refuseBoundCompletedGeneratedCache(binding.value, output);
    }
  }
  if (!isTerminal && arguments_.length === 3 && arguments_[0] === "--json" &&
      arguments_[1] === "resume" && arguments_[2] === failedV1ResumeJobId) {
    let result: Awaited<ReturnType<typeof refuseBoundFailedV1JobResume>> | undefined;
    try {
      const binding = Object.getOwnPropertyDescriptor(capabilities, "failedV1JobResume");
      if (binding !== undefined) {
        if (!Object.hasOwn(binding, "value")) throw Error();
        if (binding.value !== undefined) result = await refuseBoundFailedV1JobResume(binding.value, arguments_[2]);
      }
    } catch {
      output.stderr.write("healthmd: private failed job resume unavailable\n");
      return 1;
    }
    if (result !== undefined) {
      output.stdout.write(result.stdout);
      return result.exitCode;
    }
  }
  if (preflight?.kind === "resume") {
    const exit = await runBoundDirectResume(capabilities, preflight, output);
    if (exit !== undefined) return exit;
  }
  if (!isTerminal && arguments_.length === 4 && arguments_[0] === "--json" &&
      arguments_[1] === "status" && arguments_[2] === "--job") {
    const jobId = arguments_[3]!;
    const v2 = jobId === generatedAndroidV2StatusJobId
      ? ["generatedV2JobStatus", readHostedGeneratedAndroidV2Status, "healthmd: private generated job status unavailable\n"] as const
      : jobId === rawAndroidV2StatusJobId
        ? ["rawV2JobStatus", readHostedRawAndroidV2Status, "healthmd: private raw job status unavailable\n"] as const
        : undefined;
    if (v2 !== undefined) {
      const [key, read, unavailable] = v2;
      const binding = Object.getOwnPropertyDescriptor(capabilities, key);
      if (binding !== undefined && (!Object.hasOwn(binding, "value") || binding.value !== undefined)) {
        let result: Awaited<ReturnType<typeof read>>;
        try {
          if (!Object.hasOwn(binding, "value")) throw Error();
          result = await read(binding.value, jobId);
        } catch {
          output.stderr.write(unavailable);
          return 1;
        }
        output.stdout.write(result.stdout);
        return result.exitCode;
      }
    }
    const binding = Object.getOwnPropertyDescriptor(capabilities, "failedV1JobStatus");
    if (binding !== undefined && (!Object.hasOwn(binding, "value") || binding.value !== undefined)) {
      let result: Awaited<ReturnType<typeof readBoundFailedV1JobStatus>>;
      try {
        if (!Object.hasOwn(binding, "value")) throw Error();
        result = await readBoundFailedV1JobStatus(binding.value, arguments_[3]!);
      } catch {
        output.stderr.write("healthmd: private failed job status unavailable\n");
        return 1;
      }
      output.stdout.write(result.stdout);
      return result.exitCode;
    }
  }
  if (preflight?.kind === "source") {
    const exit = await runBoundDirectSourceStatus(capabilities, arguments_, output, preflight.human);
    if (exit !== undefined) return exit;
  }
  if (preflight?.kind === "job") {
    const v1 = Object.getOwnPropertyDescriptor(capabilities, "directV1JobStatus");
    const v2 = Object.getOwnPropertyDescriptor(capabilities, "directV2JobStatus");
    const installed = (binding: PropertyDescriptor | undefined): binding is PropertyDescriptor =>
      binding !== undefined && (!Object.hasOwn(binding, "value") || binding.value !== undefined);
    if (installed(v1) && installed(v2)) {
      output.stderr.write("healthmd: private native job status unavailable\n");
      return 1;
    }
    if (installed(v1)) return runBoundDirectJobStatus(1, v1, arguments_, preflight.jobId, output, preflight.human);
    if (installed(v2)) return runBoundDirectJobStatus(2, v2, arguments_, preflight.jobId, output, preflight.human);
  }
  if (!isTerminal && arguments_.length === 3 && arguments_[0] === "--json" &&
      arguments_[1] === "data" && arguments_[2] === "ingest") {
    // The native presenter has already bound the absolute database, manifest
    // and upload. The router receives the same command with those paths removed.
    const binding = Object.getOwnPropertyDescriptor(capabilities, "localAgentDataIngestReplay");
    if (binding !== undefined) {
      if (!Object.hasOwn(binding, "value")) {
        output.stderr.write("healthmd: private native Agent Data ingest replay unavailable\n");
        return 1;
      }
      if (binding.value !== undefined) return agentDataIngest(binding.value, output);
    }
  }
  if (!isTerminal && arguments_.length === 3 && arguments_[0] === "--json" &&
      arguments_[1] === "data" && arguments_[2] === `import`) {
    // Native already admitted the path-bearing argv and physically held synthetic inputs.
    const first = Object.getOwnPropertyDescriptor(capabilities, "localFirstDirectoryImport");
    const binding = Object.getOwnPropertyDescriptor(capabilities, "localDuplicateDirectoryImport");
    const invalid = Object.getOwnPropertyDescriptor(capabilities, "localInvalidOnlyDirectoryRetry");
    const excluded = Object.getOwnPropertyDescriptor(capabilities, "localExcludedOnlyDirectoryRetry");
    const offered = (descriptor: PropertyDescriptor | undefined): descriptor is PropertyDescriptor =>
      descriptor !== undefined && (!Object.hasOwn(descriptor, "value") || descriptor.value !== undefined);
    const invalidOffered = offered(invalid);
    const excludedOffered = offered(excluded);
    const retry = invalidOffered ? invalid : excludedOffered ? excluded : undefined;
    if (retry !== undefined) {
      if (!Object.hasOwn(retry, "value") || (invalidOffered && excludedOffered) ||
          offered(first) || offered(binding)) {
        output.stderr.write("healthmd: private native Agent Data first directory import unavailable\n");
        return 1;
      }
      return invalidOffered ? runBoundInvalidOnlyDirectoryRetry(retry.value, output)
        : runBoundExcludedOnlyDirectoryRetry(retry.value, output);
    }
    if (offered(first)) {
      if (!Object.hasOwn(first, "value") || offered(binding)) {
        output.stderr.write("healthmd: private native Agent Data first directory import unavailable\n");
        return 1;
      }
      return runBoundFirstDirectoryImport(first.value, output);
    }
    if (binding !== undefined) {
      if (!Object.hasOwn(binding, "value")) {
        output.stderr.write("healthmd: private native Agent Data duplicate import unavailable\n");
        return 1;
      }
      if (binding.value !== undefined) return duplicateDirectoryImport(binding.value, output);
    }
  }
  // Native matches the actual database/grant argv and forwards only this
  // path-free command selector alongside the opaque, already-open owner.
  const mcpAt = arguments_[0] === "--json" ? 1 : 0;
  if (!isTerminal && arguments_.length === mcpAt + 2 &&
      arguments_[mcpAt] === "mcp" && arguments_[mcpAt + 1] === "serve-data") {
    const binding = Object.getOwnPropertyDescriptor(capabilities, "localAgentDataStdio");
    if (binding !== undefined) {
      if (!Object.hasOwn(binding, "value")) {
        output.stderr.write("healthmd: private native Agent Data stdio unavailable\n");
        return 1;
      }
      if (binding.value !== undefined) return agentDataStdio(binding.value, output);
    }
  }
  const agentDataServe = runAgentDataServePreflight(arguments_, output, isTerminal);
  if (agentDataServe !== undefined) return agentDataServe;
  const agentDataWrite = runAgentDataWritePreflight(arguments_, output, isTerminal);
  if (agentDataWrite !== undefined) return agentDataWrite;
  const query = await runDesktopQuery(arguments_, output, isTerminal,
    () => Object.getOwnPropertyDescriptor(capabilities, "directQuery"));
  if (query !== undefined) return query;
  if (!isTerminal && arguments_.length === comparisonArgv.length &&
      comparisonArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundPeriodComparison(capabilities, output, encodeUtf8(comparisonArgv[8])!);
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === sleepSessionsArgv.length &&
      sleepSessionsArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(sleepSessionsArgv[8])!, "sleepSessions",
      executors.sleepSessions, "healthmd: private native sleep query unavailable\n");
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === workoutsArgv.length &&
      workoutsArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(workoutsArgv[8])!, "workouts",
      executors.workouts, "healthmd: private native workout query unavailable\n");
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === metricSeriesArgv.length &&
      metricSeriesArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(metricSeriesArguments)!, "metricSeries",
      executors.metricSeries, "healthmd: private native metric query unavailable\n");
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === coverageArgv.length &&
      coverageArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(coverageArguments)!, "coverage",
      async (argumentsUtf8, capability) => {
        if (!Object.isFrozen(capability)) throw new Error();
        const schema = Object.getOwnPropertyDescriptor(capability, "schema")?.value;
        if (schema === "healthmd.native_validated_coverage_query") {
          dataFields(capability, ["schema", "schemaVersion", "queryValidatedPage"]);
          return executors.coverage(argumentsUtf8, capability as NativeValidatedCoverageQueryCapability);
        }
        if (schema === "healthmd.native_validated_coverage_rejection_query") {
          dataFields(capability, ["schema", "schemaVersion", "queryValidatedRejection"]);
          return executors.coverageRejected(argumentsUtf8, capability as NativeValidatedCoverageRejectionCapability);
        }
        throw new Error();
      }, "healthmd: private native coverage query unavailable\n");
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === trainingEvidenceArgv.length &&
      trainingEvidenceArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(trainingEvidenceArguments)!, "trainingEvidence",
      executors.trainingEvidence, "healthmd: private native training evidence query unavailable\n");
    if (code !== undefined) return code;
  }
  if (!isTerminal && arguments_.length === trainingAlignmentArgv.length &&
      trainingAlignmentArgv.every((argument, index) => arguments_[index] === argument)) {
    const code = await runBoundNativeQuery(capabilities, output, encodeUtf8(trainingAlignmentArguments)!, "trainingAlignment",
      executors.trainingAlignment, "healthmd: private native training alignment query unavailable\n");
    if (code !== undefined) return code;
  }
  const direct = await runDesktopDirectCommand(arguments_, output, isTerminal, capabilities);
  return direct ?? runOfflineSchemaCli(arguments_, output);
}
