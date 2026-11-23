import { formatAgentDataUtcInstant, parseAgentDataStoredInstant } from "../../domain/agent-data-time.js";
import { rust188Lowercase } from "../../domain/device-name-order.js";
import { compareStrings, encodeUtf8 } from "../../encoding/utf8.js";
import { projectDirectV2DateSelection, resolveDirectDateSelection, type DirectV2DateSelection } from "../../operations/direct-date-selection.js";
import {
  DirectExportInvocationError, validateDirectExportTimeout, type DirectExportOptions, type NativeExportContext,
} from "../../operations/direct-export-input.js";
import { encodeDirectV2ExportRequest } from "../../protocol/direct-v2-export-request.js";
import { serializeDesktopJson } from "../json.js";

interface NativeAndroidExportContext extends NativeExportContext {
  readonly sourceInstallationId: string;
}

type RawFormat = "json" | "ndjson";
type RawScope = { readonly type: "all_authorized_supported_data" } |
  { readonly type: "selected_record_types"; readonly selected_metric_ids: readonly string[] };

type ExportProduct =
  | {
    readonly product_id: "android_provider_native_snapshot_v1";
    readonly provider_id: string;
    readonly format: RawFormat;
    readonly scope: RawScope;
    readonly include_exercise_routes: boolean;
  }
  | { readonly product_id: "generated_files_v1"; readonly settings_policy: "saved_device_settings" }
  | {
    readonly product_id: "generated_files_v1";
    readonly settings_policy: "profile";
    readonly profile_reference: { readonly profile_id: string };
  };

interface NativeDestinationBinding {
  readonly bindingSha256: string;
  readonly displayName?: string;
}

type AndroidExportOptions = DirectExportOptions & {
  readonly useDeviceSettings: boolean;
  readonly profileId?: string;
} & (
  | {
    readonly mode: "raw";
    readonly destinationSupplied: boolean;
    readonly fullCorpus: boolean;
    readonly provider?: string;
    readonly rawFormat?: RawFormat;
  }
  | {
    readonly mode: "generated";
    readonly outputSupplied: boolean;
    readonly nativeDestination?: NativeDestinationBinding | null;
  }
);

interface DirectV2ExportRequest {
  readonly job_id: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly source_installation_id: string;
  readonly date_selection: DirectV2DateSelection;
  readonly product: ExportProduct;
  readonly destination?: { readonly binding_sha256: string; readonly display_name: string };
}

const jobLifetimeSeconds = 7n * 24n * 60n * 60n;
const whitespace = /^\p{White_Space}$/u;

function nativeTrim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && whitespace.test(text[start]!)) start++;
  while (end > start && whitespace.test(text[end - 1]!)) end--;
  return text.slice(start, end);
}

function invocationRequest(
  input: AndroidExportOptions, context: NativeAndroidExportContext,
): { request: DirectV2ExportRequest; timeoutSeconds: number } {
  validateDirectExportTimeout(input.timeoutSeconds, "export");
  const date_selection = projectDirectV2DateSelection(resolveDirectDateSelection(input.dates, context.localToday));
  const now = parseAgentDataStoredInstant(context.createdAt);
  if (!now || now.nanos !== 0 || formatAgentDataUtcInstant(now) !== context.createdAt) {
    throw new DirectExportInvocationError("invalid native export creation time");
  }
  const base = {
    job_id: context.jobId.toLowerCase(), created_at: context.createdAt,
    expires_at: formatAgentDataUtcInstant({ seconds: now.seconds + jobLifetimeSeconds, nanos: 0 }),
    source_installation_id: context.sourceInstallationId.toLowerCase(), date_selection,
  };
  const selection = input.selection;
  const metrics = selection.metricIds ?? [];
  const canonicalSelectors = [selection.categories, selection.objectPaths, selection.fieldPointers, selection.sourceIds]
    .some(values => !!values?.length);
  if (input.mode === "raw") {
    if (input.destinationSupplied) throw new DirectExportInvocationError("--destination cannot be used with --raw");
    if (input.useDeviceSettings || input.profileId !== undefined || canonicalSelectors) {
      throw new DirectExportInvocationError(
        "Android --raw supports --metric/--all-metrics and --provider, but not generated-file settings or canonical selectors",
      );
    }
    if (selection.allMetrics && metrics.length) {
      throw new DirectExportInvocationError("--all-metrics cannot be combined with --metric");
    }
    if (input.fullCorpus && (selection.allMetrics || metrics.length)) {
      throw new DirectExportInvocationError(
        "--full-corpus already selects every supported authorized record type; remove --metric/--all-metrics",
      );
    }
    const provider = rust188Lowercase(nativeTrim(input.provider ?? "health_connect"));
    if (provider === "" || provider === "all_connected") {
      throw new DirectExportInvocationError("Android direct raw export requires one explicit provider such as health_connect");
    }
    const scope: RawScope = metrics.length === 0
      ? { type: "all_authorized_supported_data" }
      : { type: "selected_record_types", selected_metric_ids: [...new Set(metrics)].sort(compareStrings) };
    return {
      request: { ...base, product: {
        product_id: "android_provider_native_snapshot_v1", provider_id: provider, format: input.rawFormat ?? "ndjson",
        scope, include_exercise_routes: input.fullCorpus,
      } },
      timeoutSeconds: input.timeoutSeconds,
    };
  }

  if (input.outputSupplied) throw new DirectExportInvocationError("--output requires --raw");
  if (selection.allMetrics || metrics.length || canonicalSelectors) {
    throw new DirectExportInvocationError(
      "Android generated-file direct export uses saved device selections or a profile; remove CLI selectors",
    );
  }
  const profile = input.profileId === undefined ? undefined : nativeTrim(input.profileId);
  if (profile === "") throw new DirectExportInvocationError("--profile requires a non-empty profile ID");
  if (profile !== undefined && input.useDeviceSettings) {
    throw new DirectExportInvocationError(
      "--profile cannot combine with --use-device-settings; the profile owns the settings scope",
    );
  }
  const destination = input.nativeDestination;
  if (destination == null) {
    throw new DirectExportInvocationError("direct generated-file export requires --destination");
  }
  const product: ExportProduct = profile === undefined
    ? { product_id: "generated_files_v1", settings_policy: "saved_device_settings" }
    : { product_id: "generated_files_v1", settings_policy: "profile", profile_reference: { profile_id: profile } };
  return {
    request: { ...base, product, destination: {
      binding_sha256: destination.bindingSha256, display_name: destination.displayName || "Health Exports",
    } },
    timeoutSeconds: input.timeoutSeconds,
  };
}

/** Prepare the wire request after the native owner binds the Android source and any destination. */
export async function prepareDirectV2ExportInvocation(
  input: AndroidExportOptions,
  context: NativeAndroidExportContext,
  sha256: (payload: Uint8Array) => Promise<string>,
  yieldToHost: () => Promise<void>,
) {
  const invocation = invocationRequest(input, context);
  const payload = encodeUtf8(serializeDesktopJson(invocation.request));
  if (payload === undefined) throw new DirectExportInvocationError("invalid Unicode in export request");
  return { ...invocation, ...await encodeDirectV2ExportRequest(payload, sha256, yieldToHost) };
}
