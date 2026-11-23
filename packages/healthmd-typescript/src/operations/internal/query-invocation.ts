import type { JsonValue } from "../../encoding/types.js";
import { compareStrings } from "../../encoding/utf8.js";
import { queryInvocationError } from "./query-invocation-validation.js";

type ObjectValue = Extract<JsonValue, { kind: "object" }>;
type DetailLevel = "summary" | "lossless";
type Invocation = Readonly<{ query: ObjectValue; detailLevel: DetailLevel; allPages: boolean }>;
type Result = { ok: true; invocation: Invocation } | { ok: false; message: string };

const text = (value: string): JsonValue => ({ kind: "string", value });
const integer = (value: number): JsonValue => ({ kind: "number", lexeme: String(value) });
const object = (entries: Record<string, JsonValue>): ObjectValue => ({
  kind: "object", entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});
const members = (value: ObjectValue) => Object.fromEntries(value.entries.map(({ key, value }) => [key, value]));
const allAvailable = object({ type: text("all_available") });
const defaultPage = object({ max_items: integer(250), max_bytes: integer(262_144), cursor: { kind: "null" } });
const sleepMetrics = [
  "sleep_total", "sleep_bedtime", "sleep_wake", "sleep_deep", "sleep_rem", "sleep_core", "sleep_awake", "sleep_in_bed",
];
function metricIds(ids: readonly string[]): JsonValue {
  return { kind: "array", items: [...new Set(ids)].sort(compareStrings).map(text) };
}
function explicitMetrics(ids: readonly string[]) {
  return object({ type: text("explicit"), metric_ids: metricIds(ids) });
}
function appendMetrics(metrics: JsonValue, required: readonly string[]): JsonValue {
  if (metrics.kind !== "object") return metrics;
  const fields = members(metrics);
  if (fields.type?.kind !== "string" || fields.type.value !== "explicit") return metrics;
  // Admission already checked the explicit list against the native registry.
  const ids = (fields.metric_ids as Extract<JsonValue, { kind: "array" }>).items
    .map(member => (member as Extract<JsonValue, { kind: "string" }>).value);
  return object({ ...fields, metric_ids: metricIds([...ids, ...required]) });
}

const simpleOperations = new Map([
  ["healthmd_metric_chart", "metric_series"],
  ["healthmd_workouts", "workout_listing"],
  ["healthmd_coverage", "coverage"],
]);
const agentOperations = new Map([
  ["healthmd_data_catalog", "catalog"],
  ["healthmd_data_records", "records"],
  ["healthmd_data_record_read", "record_read"],
  ["healthmd_data_artifacts", "artifacts"],
  ["healthmd_data_artifact_read", "artifact_read"],
]);

/** Build the same transport-independent invocation as the Rust operation registry. */
export function normalizeQueryInvocation(tool: string, value: JsonValue): Result {
  if (value.kind !== "object") return { ok: false, message: "arguments must be an object" };
  const message = queryInvocationError(tool, value);
  if (message !== undefined) return { ok: false, message };
  const fields = members(value);
  const allPages = fields.all_pages?.kind === "boolean" && fields.all_pages.value;
  const requestedDetail = fields.detail_level?.kind === "string" ? fields.detail_level.value : undefined;
  const complete = (query: ObjectValue, detailLevel: DetailLevel): Result => ({
    ok: true, invocation: { query, detailLevel, allPages },
  });
  if (tool === "healthmd_query" || tool === "healthmd_evidence_packet") {
    return complete(fields.request as ObjectValue, requestedDetail === "lossless" ? "lossless" : "summary");
  }
  const page = fields.page ?? defaultPage;
  const sources = fields.sources ?? allAvailable;
  const agentOperation = agentOperations.get(tool);
  if (agentOperation !== undefined) {
    const operation: Record<string, JsonValue> = { type: text(agentOperation) };
    switch (agentOperation) {
      case "records":
        Object.assign(operation, {
          metrics: fields.metrics!, sources, dates: fields.dates ?? allAvailable,
          times: fields.times ?? allAvailable, detail_level: fields.detail_level!,
        });
        break;
      case "record_read": operation.record_id = fields.record_id!; break;
      case "artifact_read": operation.artifact_id = fields.artifact_id!; break;
    }
    return complete(object({
      schema: text("healthmd.agent_data_query"), schema_version: integer(1), operation: object(operation), page,
    }), requestedDetail === "lossless" ? "lossless" : "summary");
  }

  let metrics = fields.metrics;
  let operation: Record<string, JsonValue>;
  let detail: DetailLevel = requestedDetail === "lossless" ? "lossless" : "summary";
  switch (tool) {
    case "healthmd_sleep_sessions":
    case "healthmd_training_alignment": {
      const alignment = tool === "healthmd_training_alignment";
      const required = alignment ? [...sleepMetrics, "workouts"] : sleepMetrics;
      metrics = metrics === undefined ? explicitMetrics(required) : appendMetrics(metrics, required);
      detail = "lossless";
      operation = {
        type: text(alignment ? "workout_sleep_alignment" : "sleep_session_listing"),
        include_naps: fields.include_naps ?? { kind: "boolean", value: false },
      };
      if (fields.window !== undefined) operation.window = fields.window;
      if (alignment && fields.workout_activity !== undefined) operation.workout_activity = fields.workout_activity;
      break;
    }
    case "healthmd_compare_periods":
      operation = {
        type: text("period_comparison"), first: fields.first!, second: fields.second!, aggregations: fields.aggregations!,
      };
      break;
    case "healthmd_training_evidence": {
      const ids: JsonValue = fields.detail_ids ?? { kind: "array", items: [] };
      if (requestedDetail === undefined && (ids.kind !== "array" || ids.items.length > 0)) detail = "lossless";
      operation = { type: text("derive_packet"), kind: text("training"), detail_ids: ids };
      metrics ??= explicitMetrics(["workouts"]);
      break;
    }
    default: {
      const type = simpleOperations.get(tool);
      if (type === undefined) return { ok: false, message: "unknown query tool" };
      operation = { type: text(type) };
      if (tool === "healthmd_workouts") metrics ??= explicitMetrics(["workouts"]);
    }
  }
  return complete(object({
    schema: text("healthmd.query_request"), schema_version: integer(1),
    dates: fields.dates!, metrics: metrics!, sources, page, operation: object(operation),
  }), detail);
}
