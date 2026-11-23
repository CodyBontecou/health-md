import { resolveDirectDateSelection, type DirectDateOptions, type DirectV1DateSelection } from "./direct-date-selection.js";
import {
  normalizeExtractSelection, normalizeGeneratedFileSelection, type CanonicalSelection, type ExportSelectionInput,
} from "./direct-export-selection.js";

interface NativeRequestContext {
  readonly jobId: string;
  readonly createdAt: string;
  readonly localToday: string;
}

interface ExportOptions {
  readonly dates: DirectDateOptions;
  readonly selection: ExportSelectionInput;
  readonly timeoutSeconds: number;
}

interface ProfileReference {
  readonly profileID: string;
  readonly name?: string;
}

type SettingsPolicy = "requested_dates_only" | "current_iphone_settings" | "profile";

interface RequestBase {
  readonly protocolVersion: 1;
  readonly jobID: string;
  readonly createdAt: string;
  readonly dateSelection: DirectV1DateSelection;
}

interface GeneratedFileRequest extends RequestBase {
  readonly settingsPolicy: SettingsPolicy;
  readonly profileReference?: ProfileReference;
  readonly canonicalSelection?: CanonicalSelection;
  readonly responseMode: "write_files";
  readonly destination: { readonly rootPath: string };
}

interface RawRequest extends RequestBase {
  readonly settingsPolicy: "requested_dates_only";
  readonly canonicalSelection?: CanonicalSelection;
  readonly responseMode: "raw_json";
  readonly rawProfile: "canonical_source_records_v1" | "health_data_projection";
}

interface ExportInvocation<Request> {
  readonly request: Request;
  readonly timeoutSeconds: number;
}

export class DirectExportInvocationError extends Error {
  readonly code = "healthmd_invalid_arguments";
}

function validateTimeout(timeout: number, command: "export" | "extract"): void {
  if (!Number.isInteger(timeout) || timeout < 5 || timeout > 900) {
    throw new DirectExportInvocationError(command + " timeout must be between 5 and 900 seconds");
  }
}

function baseRequest(dates: DirectDateOptions, context: NativeRequestContext): RequestBase {
  return {
    protocolVersion: 1, jobID: context.jobId.toUpperCase(), createdAt: context.createdAt,
    dateSelection: resolveDirectDateSelection(dates, context.localToday),
  };
}

function requestsSelection(selection: ExportSelectionInput): boolean {
  return selection.allMetrics === true ||
    [selection.metricIds, selection.categories, selection.sourceIds].some(values => !!values?.length);
}

/** Compose the v1 request after native destination admission. This function never opens a path. */
export function buildDirectV1GeneratedInvocation(
  input: ExportOptions & {
    readonly useDeviceSettings: boolean;
    readonly profile?: ProfileReference;
    readonly nativeDestination: { readonly rootPath: string; readonly absolute: boolean };
  },
  context: NativeRequestContext,
): ExportInvocation<GeneratedFileRequest> {
  validateTimeout(input.timeoutSeconds, "export");
  if (!input.nativeDestination.absolute || input.nativeDestination.rootPath === "") {
    throw new DirectExportInvocationError("destination must be an existing absolute directory");
  }
  const profile = input.profile;
  if (profile !== undefined) {
    if (input.useDeviceSettings) {
      throw new DirectExportInvocationError("profile policy cannot combine with device settings; the profile owns settings");
    }
    if (requestsSelection(input.selection)) {
      throw new DirectExportInvocationError("profile policy cannot combine with metric/category selectors; the profile owns scope");
    }
    if (/^\p{White_Space}*$/u.test(profile.profileID)) {
      throw new DirectExportInvocationError("profile reference requires a profile ID");
    }
  }
  const base = baseRequest(input.dates, context);
  const selection = normalizeGeneratedFileSelection(input.selection, input.useDeviceSettings);
  const settingsPolicy = profile !== undefined ? "profile"
    : input.useDeviceSettings ? "current_iphone_settings" : "requested_dates_only";
  return {
    request: {
      ...base, settingsPolicy, ...(profile !== undefined ? { profileReference: {
        profileID: profile.profileID, ...(profile.name !== undefined ? { name: profile.name } : {}),
      } } : {}),
      responseMode: "write_files",
      ...(selection !== null ? { canonicalSelection: selection } : {}),
      destination: { rootPath: input.nativeDestination.rootPath },
    },
    timeoutSeconds: input.timeoutSeconds,
  };
}

/** Compose the iOS raw export request after the incumbent selected iOS as the source. */
export function buildDirectV1RawInvocation(
  input: ExportOptions & {
    readonly fullCorpus: boolean;
    readonly destinationSupplied: boolean;
    readonly useDeviceSettings: boolean;
    readonly profileSupplied: boolean;
  },
  context: NativeRequestContext,
): ExportInvocation<RawRequest> {
  validateTimeout(input.timeoutSeconds, "export");
  if (input.destinationSupplied) throw new DirectExportInvocationError("--destination cannot be used with --raw");
  if (input.useDeviceSettings || input.profileSupplied || requestsSelection(input.selection) ||
      input.selection.objectPaths?.length || input.selection.fieldPointers?.length) {
    throw new DirectExportInvocationError(
      "iOS --raw cannot combine with saved settings, profiles, or selectors; use --full-corpus for the complete supported public metric scope",
    );
  }
  const base = baseRequest(input.dates, context);
  return {
    request: {
      ...base, settingsPolicy: "requested_dates_only", responseMode: "raw_json",
      ...(input.fullCorpus ? {
        rawProfile: "health_data_projection",
        canonicalSelection: normalizeExtractSelection({ allMetrics: true, objectPaths: ["archive"] }).selection,
      } : { rawProfile: "canonical_source_records_v1" }),
    },
    timeoutSeconds: input.timeoutSeconds,
  };
}

/** Compose the request and local JSON Pointers for an admitted iOS canonical extraction. */
export function buildDirectV1ExtractInvocation(
  input: ExportOptions, context: NativeRequestContext,
): ExportInvocation<RawRequest> & { readonly projectionPointers: readonly string[] } {
  validateTimeout(input.timeoutSeconds, "extract");
  const { selection, projectionPointers } = normalizeExtractSelection(input.selection);
  return {
    request: {
      ...baseRequest(input.dates, context), settingsPolicy: "requested_dates_only", responseMode: "raw_json",
      rawProfile: "health_data_projection", canonicalSelection: selection,
    },
    timeoutSeconds: input.timeoutSeconds,
    projectionPointers,
  };
}
