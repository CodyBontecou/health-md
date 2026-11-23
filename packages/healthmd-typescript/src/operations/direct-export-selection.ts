import { compareStrings, encodeUtf8 } from "../encoding/utf8.js";

type Detail = "summary" | "lossless";

export interface ExportSelectionInput {
  readonly metricIds?: readonly string[];
  readonly categories?: readonly string[];
  readonly allMetrics?: boolean;
  readonly detail?: Detail;
  readonly objectPaths?: readonly string[];
  readonly fieldPointers?: readonly string[];
  readonly sourceIds?: readonly string[];
}

export interface CanonicalSelection {
  readonly metricIDs: readonly string[];
  readonly categories: readonly string[];
  readonly sourceIDs: readonly string[];
  readonly objectPaths: readonly string[];
  readonly fieldPointers: readonly string[];
  readonly allMetrics: boolean;
  readonly detailLevel: Detail;
}

export class ExportSelectionError extends Error {
  readonly code = "healthmd_invalid_arguments";
}

const categoriesByAlias = new Map<string, readonly [path: string, category: string]>([
  ["sleep", ["/sleep", "Sleep"]], ["activity", ["/activity", "Activity"]],
  ["heart", ["/heart", "Heart"]], ["vitals", ["/vitals", "Vitals"]],
  ["body", ["/body", "Body Measurements"]], ["nutrition", ["/nutrition", "Nutrition"]],
  ["mindfulness", ["/mindfulness", "Mindfulness"]], ["mobility", ["/mobility", "Mobility"]],
  ["hearing", ["/hearing", "Hearing"]], ["reproductive-health", ["/reproductiveHealth", "Reproductive Health"]],
  ["cycling", ["/cyclingPerformance", "Cycling"]], ["vitamins", ["/vitamins", "Vitamins"]],
  ["minerals", ["/minerals", "Minerals"]], ["symptoms", ["/symptoms", "Symptoms"]],
  ["medications", ["/medications", "Medications"]], ["other", ["/other", "Other"]],
  ["workouts", ["/workouts", "Workouts"]],
]);
const archiveRoot = "/healthkit_record_archive";
const archiveByAlias = new Map([
  ["archive", archiveRoot], ["records", archiveRoot + "/records"],
  ["external-records", archiveRoot + "/external_records"],
  ["query-results", archiveRoot + "/query_manifest/results"],
  ["warnings", archiveRoot + "/integrity_warnings"],
]);

function sortedUnique(values: readonly string[] = []): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function validatePointer(pointer: string): void {
  if (!pointer.startsWith("/") || pointer.length > 1024 || (encodeUtf8(pointer)?.length ?? Infinity) > 1024 ||
      /[\x00-\x1f\x7f]/u.test(pointer)) {
    throw new ExportSelectionError("canonical JSON Pointer must begin with / and contain no control characters");
  }
  if (/~(?![01])/u.test(pointer)) {
    throw new ExportSelectionError("canonical JSON Pointer contains an invalid ~ escape");
  }
}

function resolveObject(input: string): { path: string; category?: string } {
  if (input.startsWith("/")) {
    validatePointer(input);
    return { path: input };
  }
  const alias = input.toLowerCase().replaceAll("_", "-");
  const category = categoriesByAlias.get(alias);
  if (category !== undefined) return { path: category[0], category: category[1] };
  const archive = archiveByAlias.get(alias);
  if (archive !== undefined) return { path: archive };
  throw new ExportSelectionError("unknown canonical object or JSON Pointer");
}

function rejectAllMetricsConflict(allMetrics: boolean, metrics: readonly string[], categories: readonly string[]) {
  if (allMetrics && (metrics.length || categories.length)) {
    throw new ExportSelectionError("--all-metrics cannot be combined with --metric or --category");
  }
}

function appleSources(values: readonly string[] | undefined, operation: string): string[] {
  const sources = sortedUnique(values);
  if (sources.length === 0) return ["apple_health"];
  if (sources.length === 1 && sources[0] === "apple_health") return sources;
  throw new ExportSelectionError(operation + " currently supports only --source apple_health");
}

/** Normalize canonical extraction without opening a credential store or preparing a transfer. */
export function normalizeExtractSelection(input: ExportSelectionInput): {
  readonly selection: CanonicalSelection;
  readonly projectionPointers: readonly string[];
} {
  const categoryInputs = [...(input.categories ?? [])];
  const objects = [];
  for (const value of input.objectPaths ?? []) {
    const { path, category } = resolveObject(value);
    objects.push(path);
    if (category !== undefined) categoryInputs.push(category);
  }
  const fields = input.fieldPointers ?? [];
  for (const field of fields) validatePointer(field);
  const metricIDs = sortedUnique(input.metricIds);
  const categories = sortedUnique(categoryInputs);
  const allMetrics = input.allMetrics ?? false;
  rejectAllMetricsConflict(allMetrics, metricIDs, categories);
  if (!allMetrics && !metricIDs.length && !categories.length) {
    throw new ExportSelectionError("extract requires --metric, --category, a category object, or --all-metrics");
  }
  const sourceIDs = appleSources(input.sourceIds, "canonical extraction");
  const objectPaths = sortedUnique(objects);
  const fieldPointers = sortedUnique(fields);
  const projectionPointers = sortedUnique([...objectPaths, ...fieldPointers]);
  const lossless = input.detail === "lossless" || projectionPointers.some(path => path.startsWith(archiveRoot));
  return {
    selection: { metricIDs, categories, sourceIDs, objectPaths, fieldPointers,
      allMetrics, detailLevel: lossless ? "lossless" : "summary" },
    projectionPointers,
  };
}

/** The caller retains destination admission and the choice of mobile product and settings policy. */
export function normalizeGeneratedFileSelection(
  input: ExportSelectionInput, useDeviceSettings: boolean,
): CanonicalSelection | null {
  if (input.objectPaths?.length || input.fieldPointers?.length) {
    throw new ExportSelectionError("--object and --field are available only with extract");
  }
  const metricIDs = sortedUnique(input.metricIds);
  const categories = sortedUnique(input.categories);
  const allMetrics = input.allMetrics ?? false;
  rejectAllMetricsConflict(allMetrics, metricIDs, categories);
  const requested = allMetrics || metricIDs.length > 0 || categories.length > 0 || (input.sourceIds?.length ?? 0) > 0;
  if (useDeviceSettings && requested) {
    throw new ExportSelectionError("request-scoped selection cannot use --use-device-settings");
  }
  const sourceIDs = appleSources(input.sourceIds, "generated-file selection");
  if (!requested) return null;
  return { metricIDs, categories, sourceIDs, objectPaths: [], fieldPointers: [],
    allMetrics, detailLevel: input.detail ?? "summary" };
}
