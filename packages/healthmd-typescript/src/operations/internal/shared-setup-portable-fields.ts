import type { JsonEntry, JsonValue } from "../../encoding/types.js";
import { sharedSetupField as field } from "./shared-setup-envelope-json.js";

const formats = ["csv", "json", "markdown", "obsidian_bases"];
const dateFormats = ["iso8601", "us_short", "us_long", "eu_short", "eu_dot", "eu_long", "compact", "friendly"];
const timeFormats = ["hour_24", "hour_24_seconds", "hour_12", "hour_12_seconds"];
const controls = /[\u0000-\u001f\u0085\u2028\u2029]/u;

function fields(value: JsonValue | undefined): readonly JsonEntry[] {
  return value?.kind === "object" ? value.entries : [];
}

function fits(value: string, maximum: number): boolean {
  return value.length <= maximum || (value.length <= maximum * 2 && [...value].length <= maximum);
}

function label(value: JsonValue | undefined): value is { kind: "string"; value: string } {
  return value?.kind === "string" && value.value.trim().length > 0 &&
    fits(value.value, 256) && !controls.test(value.value);
}

function oneOf(value: JsonValue | undefined, allowed: readonly string[]): boolean {
  return value?.kind === "string" && allowed.includes(value.value);
}

function hasBooleans(object: readonly JsonEntry[], ...keys: string[]): boolean {
  return keys.every((key) => field(object, key)?.kind === "boolean");
}

function path(value: JsonValue | undefined, filename = false): boolean {
  if (value?.kind !== "string") return false;
  const text = value.value;
  if (!fits(text, 4_096) || controls.test(text) || /[\\%]/u.test(text) || /^[a-z]:/iu.test(text) ||
      text.includes("://")) return false;
  if (text === "") return !filename;
  const components = text.split("/");
  return (!filename || components.length === 1) &&
    components.every((component) => component !== "" && component !== "." && component !== "..");
}

function validExport(value: JsonValue | undefined): boolean {
  const object = fields(value);
  const selected = field(object, "formats");
  if (selected?.kind !== "array" || selected.items.length > formats.length) return false;
  let previous = -1;
  for (const item of selected.items) {
    const index = item.kind === "string" ? formats.indexOf(item.value) : -1;
    if (index <= previous) return false;
    previous = index;
  }
  return hasBooleans(object, "include_metadata", "group_by_category") &&
    oneOf(field(object, "write_mode"), ["overwrite", "append", "update"]) &&
    oneOf(field(object, "compatibility_detail"), ["summary", "selected_time_series"]) &&
    path(field(object, "filename_template"), true) && path(field(object, "folder_template"));
}

function validFrontmatter(value: JsonValue | undefined): boolean {
  const object = fields(value);
  const rows = field(object, "fields");
  const custom = field(object, "custom_values");
  const placeholders = field(object, "placeholders");
  const typeValue = field(object, "type_value");
  if (rows?.kind !== "array" || rows.items.length > 256 || custom?.kind !== "object" ||
      custom.entries.length > 128 || placeholders?.kind !== "array" || placeholders.items.length > 128 ||
      typeValue?.kind !== "string" || !fits(typeValue.value, 4_096) ||
      !label(field(object, "date_key")) || !label(field(object, "type_key")) ||
      !hasBooleans(object, "include_date", "include_type") ||
      !oneOf(field(object, "key_style"), ["snake_case", "camel_case"])) return false;

  for (const row of rows.items) {
    const item = fields(row);
    if (!label(field(item, "source_key")) || !label(field(item, "output_key")) ||
        !hasBooleans(item, "enabled")) return false;
  }
  const customKeys = new Set<string>();
  for (const { key, value: content } of custom.entries) {
    if (!label({ kind: "string", value: key }) || customKeys.has(key) ||
        content.kind !== "string" || !fits(content.value, 4_096)) return false;
    customKeys.add(key);
  }
  const names = new Set<string>();
  for (const item of placeholders.items) {
    if (!label(item) || names.has(item.value)) return false;
    names.add(item.value);
  }
  // Field order and repeated source or output keys are meaningful to the writer.
  return true;
}

function validPresentation(value: JsonValue | undefined): boolean {
  const object = fields(value);
  const markdown = fields(field(object, "markdown"));
  const header = field(markdown, "header_level");
  return oneOf(field(object, "date_format"), dateFormats) &&
    oneOf(field(object, "time_format"), timeFormats) &&
    oneOf(field(object, "units"), ["metric", "imperial"]) &&
    validFrontmatter(field(object, "frontmatter")) &&
    oneOf(field(markdown, "style"), ["standard", "compact", "detailed", "custom"]) &&
    oneOf(field(markdown, "bullet_style"), ["dash", "asterisk", "plus"]) &&
    oneOf(field(markdown, "origin_dialect"), ["portable", "apple", "android"]) &&
    field(markdown, "custom_text")?.kind === "string" &&
    header?.kind === "number" && /^[1-6]$/.test(header.lexeme) &&
    hasBooleans(markdown, "use_emoji", "include_summary");
}

function integer(value: JsonValue | undefined, minimum: number, maximum: number): boolean {
  if (value?.kind !== "number" || !/^(0|[1-9][0-9]*)$/.test(value.lexeme)) return false;
  const number = Number(value.lexeme);
  return number >= minimum && number <= maximum;
}

function validDestination(value: JsonValue | undefined): boolean {
  const object = fields(value);
  const kind = field(object, "kind");
  if (kind?.kind !== "string" || !["device_folder", "connected_mac", "api_endpoint", "cloud"].includes(kind.value)) return false;
  const endpoint = field(object, "api_endpoint");
  if (endpoint?.kind === "null") return true;
  if (kind.value !== "api_endpoint" || endpoint?.kind !== "object") return false;

  const hint = endpoint.entries;
  const host = field(hint, "host");
  const urlPath = field(hint, "path");
  const port = field(hint, "port");
  const credentials = field(hint, "credentials_required");
  return oneOf(field(hint, "scheme"), ["https"]) &&
    credentials?.kind === "boolean" && credentials.value && hasBooleans(hint, "query_omitted") &&
    host?.kind === "string" && host.value.length <= 253 &&
    host.value.split(".").every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) &&
    (port?.kind === "null" || integer(port, 1, 65_535)) &&
    urlPath?.kind === "string" && urlPath.value.length <= 2_048 && !urlPath.value.startsWith("//") &&
    /^\/[A-Za-z0-9._~!$&'()*+,;=:@/\-]*$/.test(urlPath.value);
}

function validDate(value: JsonValue | undefined): boolean {
  if (value?.kind !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value.value)) return false;
  const year = Number(value.value.slice(0, 4));
  const month = Number(value.value.slice(5, 7));
  const day = Number(value.value.slice(8, 10));
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= monthDays[month - 1]!;
}

function validSchedule(value: JsonValue | undefined): boolean {
  if (value?.kind === "null") return true;
  const schedule = fields(value);
  const cadence = fields(field(schedule, "cadence"));
  const time = fields(field(schedule, "local_time"));
  return hasBooleans(schedule, "activation_requested") &&
    oneOf(field(schedule, "date_window"), ["past_complete_days"]) &&
    integer(field(cadence, "value"), 1, 365) &&
    oneOf(field(cadence, "unit"), ["days", "weeks", "months"]) &&
    validDate(field(cadence, "anchor_date")) &&
    integer(field(time, "hour"), 0, 23) && integer(field(time, "minute"), 0, 59) &&
    integer(field(schedule, "weekday"), 1, 7) && integer(field(schedule, "lookback_days"), 1, 365);
}

function validAppleExtension(value: JsonValue | undefined, commonSchedule: JsonValue | undefined, writer: boolean): boolean {
  if (value?.kind === "null") return !writer;
  const apple = fields(value);
  const exports = fields(field(apple, "export"));
  const daily = fields(field(apple, "daily_notes"));
  const schedule = field(apple, "schedule");
  if (!integer(field(apple, "extension_version"), 2, 2) ||
      !hasBooleans(exports, "archive_files", "generate_range_summary", "include_data_dictionary",
        "organize_formats_into_folders", "summary_only") ||
      !oneOf(field(exports, "healthkit_source_archive"), ["none", "canonical_v1"]) ||
      !hasBooleans(daily, "only")) return false;
  if (writer && (schedule?.kind === "null") !== (commonSchedule?.kind === "null")) return false;
  if (schedule?.kind === "null") return true;

  const detail = fields(schedule);
  const frequency = field(detail, "frequency");
  const unit = field(detail, "custom_unit");
  const refresh = field(detail, "today_refresh_interval_hours");
  if (frequency?.kind !== "string" || !["daily", "weekly", "custom"].includes(frequency.value) ||
      unit?.kind !== "string" || !["days", "weeks", "months"].includes(unit.value) ||
      refresh?.kind !== "number" || !["3", "6", "12"].includes(refresh.lexeme) ||
      !hasBooleans(detail, "today_refresh_requested")) return false;
  if (!writer) return true;
  const cadence = fields(field(fields(commonSchedule), "cadence"));
  const expectedUnit = frequency.value === "daily" ? "days" : frequency.value === "weekly" ? "weeks" : unit.value;
  return oneOf(field(cadence, "unit"), [expectedUnit]) &&
    (frequency.value === "custom" || integer(field(cadence, "value"), 1, 1));
}

function validAndroidExtension(value: JsonValue | undefined, writer: boolean): boolean {
  if (value?.kind === "null") return !writer;
  const android = fields(value);
  const exports = fields(field(android, "export"));
  const categories = fields(field(exports, "legacy_data_types"));
  const raw = fields(field(exports, "raw_snapshot"));
  return integer(field(android, "extension_version"), 2, 2) &&
    oneOf(field(exports, "mode"), ["compatibility", "raw_snapshot"]) &&
    oneOf(field(exports, "legacy_primary_format"), formats) &&
    oneOf(field(exports, "compatibility_profile"), ["frozen_v4", "analytical_v5"]) &&
    oneOf(field(exports, "folder_organization"), ["flat", "by_year", "by_month", "by_year_month"]) &&
    path(field(exports, "subfolder")) &&
    hasBooleans(exports, "include_android_native_fields", "include_legacy_aliases") &&
    hasBooleans(categories, "sleep", "activity", "heart", "vitals", "body", "nutrition", "mobility",
      "reproductive_health", "mindfulness", "workouts", "planned_workouts", "medical_resources") &&
    oneOf(field(raw, "format"), ["json", "ndjson"]) &&
    oneOf(field(raw, "scope"), ["selected_record_types", "all_authorized_supported_data"]) &&
    hasBooleans(raw, "include_exercise_routes") &&
    integer(field(raw, "page_size"), 1, 5_000);
}

export type PortableFieldsFailure = "invalid_export" | "invalid_presentation" | "invalid_individual_entries"
  | "invalid_daily_notes" | "invalid_destination" | "invalid_schedule" | "invalid_platform_extensions";

/** Runs after profile identity and metric row shape checks. */
export function portableFieldsProblem(profile: readonly JsonEntry[], writerIsApple: boolean): PortableFieldsFailure | undefined {
  if (!validExport(field(profile, "export"))) return "invalid_export";
  if (!validPresentation(field(profile, "presentation"))) return "invalid_presentation";

  const individual = fields(field(profile, "individual_entries"));
  if (!hasBooleans(individual, "enabled", "organize_by_category") ||
      !path(field(individual, "entries_folder")) || !path(field(individual, "filename_template"), true)) {
    return "invalid_individual_entries";
  }
  for (const row of fields(field(individual, "metrics"))) {
    const folder = field(fields(row.value), "custom_folder");
    if (folder?.kind !== "null" && !path(folder)) return "invalid_individual_entries";
  }

  const daily = fields(field(profile, "daily_notes"));
  if (!hasBooleans(daily, "enabled", "create_if_missing", "inject_sections") ||
      !path(field(daily, "folder")) || !path(field(daily, "filename_template"), true)) return "invalid_daily_notes";
  if (!validDestination(field(profile, "destination"))) return "invalid_destination";
  const schedule = field(profile, "schedule");
  if (!validSchedule(schedule)) return "invalid_schedule";
  const extensions = fields(field(profile, "platform_extensions"));
  if (!validAppleExtension(field(extensions, "apple"), schedule, writerIsApple) ||
      !validAndroidExtension(field(extensions, "android"), !writerIsApple)) return "invalid_platform_extensions";
  return undefined;
}
