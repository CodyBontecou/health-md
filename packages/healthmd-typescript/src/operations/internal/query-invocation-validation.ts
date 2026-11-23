import type { JsonValue } from "../../encoding/types.js";
import { encodeUtf8 } from "../../encoding/utf8.js";
import { compareAgentDataInstants, parseAgentDataGrantDate, parseAgentDataGrantInstant } from "../../domain/agent-data-time.js";
import { identifiers, integer, interval, selection } from "./agent-data.js";

const common = ["dates", "metrics", "sources", "page", "detail_level", "all_pages"];
const allowed = new Map<string, readonly string[]>([
  ["healthmd_metric_chart", common],
  ["healthmd_workouts", common],
  ["healthmd_coverage", common],
  ["healthmd_sleep_sessions", [...common, "include_naps", "window"]],
  ["healthmd_training_alignment", [...common, "include_naps", "window", "workout_activity"]],
  ["healthmd_compare_periods", [...common, "first", "second", "aggregations"]],
  ["healthmd_training_evidence", [...common, "detail_ids"]],
  ["healthmd_query", ["request", "detail_level", "all_pages"]],
  ["healthmd_evidence_packet", ["request", "detail_level", "all_pages"]],
  ["healthmd_data_catalog", ["page", "all_pages"]],
  ["healthmd_data_artifacts", ["page", "all_pages"]],
  ["healthmd_data_records", [...common, "times"]],
  ["healthmd_data_record_read", ["record_id", "page", "all_pages"]],
  ["healthmd_data_artifact_read", ["artifact_id", "page", "all_pages"]],
]);

type Fields = ReadonlyMap<string, JsonValue>;
function fields(value: JsonValue | undefined): Fields | undefined {
  // serde_json::Value retains the last value of each key.
  if (value?.kind === "object") return new Map(value.entries.map(({key, value}) => [key, value]));
}

function string(value: JsonValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

const allAvailable: JsonValue = { kind: "object", entries: [{ key: "type", value: { kind: "string", value: "all_available" } }] };

function dataQueryError(tool: string, args: Fields): string | undefined {
  const metric = args.get("metrics");
  const detail = string(args.get("detail_level"));
  if (tool === "healthmd_data_records") {
    if (metric === undefined) return "metrics are required";
    if (detail === undefined) return "detail_level is required";
    if (detail !== "common" && detail !== "lossless") return "invalid agent data query";
  }
  const idKey = tool === "healthmd_data_record_read" ? "record_id" :
    tool === "healthmd_data_artifact_read" ? "artifact_id" : undefined;
  const id = idKey === undefined ? undefined : args.get(idKey);
  if (idKey !== undefined && id === undefined) return idKey + " is required";
  if (id !== undefined && id.kind !== "string") return "invalid agent data query";

  // Rust deserializes the whole request before applying any semantic limits.
  try {
    const page = fields(args.get("page"));
    let pageOutOfBounds = false;
    if (args.has("page")) {
      if (page === undefined || [...page.keys()].some(key => !["max_items", "max_bytes", "cursor"].includes(key))) {
        return "invalid agent data query";
      }
      const items = integer(page.get("max_items")), bytes = integer(page.get("max_bytes"));
      const cursor = page.get("cursor");
      if (items < 0n || bytes < 0n || (cursor !== undefined && cursor.kind !== "null" && cursor.kind !== "string")) {
        return "invalid agent data query";
      }
      pageOutOfBounds = items === 0n || items > 1_000n || bytes === 0n || bytes > 1_048_576n ||
        (cursor?.kind === "string" && encodeUtf8(cursor.value)!.length > 8_192);
    }
    if (metric === undefined) {
      if (pageOutOfBounds) return "invalid agent data page bounds";
      if (id?.kind === "string" && !/^[0-9a-f]{64}$/.test(id.value)) return "invalid agent data identifier";
      return;
    }
    const metrics = selection(metric, "metric_ids");
    const sources = selection(args.get("sources") ?? allAvailable, "source_ids");
    const dates = interval(args.get("dates") ?? allAvailable, "start_date", "end_date", parseAgentDataGrantDate);
    const times = interval(args.get("times") ?? allAvailable, "start_inclusive", "end_exclusive", parseAgentDataGrantInstant);
    if (pageOutOfBounds) return "invalid agent data page bounds";
    try { identifiers(metrics, 512, 512); } catch { return "invalid agent data metric selection"; }
    try { identifiers(sources, 128, 128); } catch { return "invalid agent data source selection"; }
    if (dates !== null && dates[0].days > dates[1].days) return "invalid agent data date range";
    if (times !== null && compareAgentDataInstants(times[0], times[1]) >= 0) return "invalid agent data time range";
  } catch {
    return "invalid agent data query";
  }
}

/** Validate the operation's registry inputs before the native backend can be opened. */
export function queryInvocationError(tool: string, value: JsonValue): string | undefined {
  const args = fields(value);
  if (args === undefined) return "arguments must be an object";
  if (args.has("all_pages") && args.get("all_pages")?.kind !== "boolean") return "all_pages must be a boolean";
  const keys = allowed.get(tool);
  if (keys === undefined) return "unknown query tool";
  if ([...args.keys()].some(key => !keys.includes(key))) return "unknown argument";
  if (tool.startsWith("healthmd_data_")) return dataQueryError(tool, args);

  const detail = string(args.get("detail_level"));
  if (tool === "healthmd_query" || tool === "healthmd_evidence_packet") {
    if (args.get("request")?.kind !== "object") return "request must be an object";
  } else {
    if (tool === "healthmd_sleep_sessions" || tool === "healthmd_training_alignment") {
      const metrics = fields(args.get("metrics"));
      if (args.has("metrics") && metrics === undefined) return "metrics must be an object";
      if (string(metrics?.get("type")) === "explicit") {
        const ids = metrics?.get("metric_ids");
        if (ids?.kind !== "array") return "metric_ids must be an array";
        if (ids.items.some(id => id.kind !== "string")) return "invalid metric id";
      }
      // Both sleep operations force lossless detail before checking dates.
      return args.has("dates") ? undefined : "dates are required";
    }
    if (tool === "healthmd_compare_periods") {
      if (!args.has("first")) return "first is required";
      if (!args.has("second")) return "second is required";
      if (!args.has("aggregations")) return "aggregations are required";
    }
    if (!args.has("dates")) return "dates are required";
    if (["healthmd_metric_chart", "healthmd_coverage", "healthmd_compare_periods"].includes(tool) && !args.has("metrics")) {
      return "metrics are required";
    }
  }
  if (detail !== undefined && detail !== "summary" && detail !== "lossless") return "invalid detail_level";
}
