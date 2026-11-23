import { exactScalars } from "../../encoding/numbers.js";
import type { JsonValue } from "../../encoding/types.js";
import { compareStrings, encodeUtf8 } from "../../encoding/utf8.js";
import type { DesktopOutput } from "../json.js";
import { presentationLabel, terminalPresentation } from "./structured-presentation.js";

type Scalar = Exclude<JsonValue, { kind: "array" | "object" }>;
function scalar(value: JsonValue): value is Scalar {
  return value.kind !== "object" && value.kind !== "array";
}

function inline(value: Scalar): string {
  switch (value.kind) {
    case "null": return "None";
    case "boolean": return value.value ? "Yes" : "No";
    case "number": return exactScalars.formatSerdeNumber(exactScalars.parseSerdeNumber(value.lexeme)!)!;
    case "string": return value.value;
  }
}

function members(value: JsonValue | undefined): Map<string, JsonValue> {
  return new Map(value?.kind === "object" ? value.entries.map(({ key, value }) => [key, value]) : []);
}

function string(value: JsonValue | undefined) {
  return value?.kind === "string" ? value.value : undefined;
}

function withoutHistory(page: JsonValue, dropEmptyMetadata: boolean): JsonValue {
  if (page.kind !== "object") return page;
  const fields = members(page);
  const metadata = fields.get("metadata");
  if (string(fields.get("schema")) !== "healthmd.query_response" || metadata?.kind !== "object") return page;
  const visible = members(metadata);
  visible.delete("history_assessment");
  if (visible.size === 0 && dropEmptyMetadata) fields.delete("metadata");
  else fields.set("metadata", {
    kind: "object", entries: [...visible].map(([key, value]) => ({ key, value })),
  });
  return { kind: "object", entries: [...fields].map(([key, value]) => ({ key, value })) };
}

/** History disclosure is supplied by the native page owner. The formatter never interprets receipts. */
export function renderDocumentPresentation(
  response: JsonValue,
  presentation: DesktopOutput["presentation"],
  disclosureFor?: (page: JsonValue) => string | undefined,
): string {
  const { lines, wrap, heading, section, finish } = terminalPresentation(presentation);
  const fields = members(response);
  const schema = string(fields.get("schema"));
  const status = string(fields.get("status"));
  const titleStyle = status === "success" ? "success" :
    status === "error" || status === "failed" ? "error" :
    status === "warning" || status === "paused" || status === "cancelled" ? "warning" : undefined;

  function renderFields(fields: Map<string, JsonValue>, indent: number): void {
    for (const key of [...fields.keys()].sort(compareStrings)) {
      renderField(key, fields.get(key)!, indent);
    }
  }

  function renderField(key: string, value: JsonValue, indent: number): void {
    const name = presentationLabel(key);
    const prefix = " ".repeat(indent);
    if (value.kind === "string") {
      wrap(name + ": " + value.value, indent);
      return;
    }
    if (scalar(value)) {
      lines.push(prefix + name + ": " + inline(value));
      return;
    }
    if (value.kind === "array" && value.items.every(scalar)) {
      const joined = value.items.map(inline).join(", ");
      if (encodeUtf8(joined)!.length < 80) {
        lines.push(prefix + name + ": " + joined);
        return;
      }
    }
    lines.push(prefix + name);
    renderValue(value, indent + 2);
  }

  function renderValue(value: JsonValue, indent: number): void {
    if (scalar(value)) {
      wrap(inline(value), indent);
    } else if (value.kind === "object") {
      if (value.entries.length === 0) wrap("None", indent);
      else renderFields(members(value), indent);
    } else if (value.items.length === 0) {
      wrap("None", indent);
    } else if (value.items.every(scalar)) {
      for (const item of value.items) wrap("- " + inline(item), indent);
    } else {
      for (const [index, item] of value.items.entries()) {
        if (index > 0) lines.push("");
        if (item.kind === "object") {
          lines.push(" ".repeat(indent) + "-");
          renderValue(item, indent + 2);
        } else {
          renderValue(item, indent);
        }
      }
    }
  }

  const title = status === "success" ? "Success" : schema === "healthmd.direct_devices" ? "Paired devices" :
    schema === undefined ? "Health.md result" : presentationLabel(schema.split(".").at(-1)!);
  heading(title);
  wrap(string(fields.get("message")));
  let pages: readonly JsonValue[] = [];
  if (schema === "healthmd.query_response") {
    pages = [response];
  } else if (schema === "healthmd.mcp_query_pages") {
    const results = fields.get("pages");
    if (results?.kind === "array") {
      pages = results.items;
      fields.set("pages", { kind: "array", items: pages.map(page => withoutHistory(page, false)) });
    }
  }
  if (response.kind === "object") {
    const visible = schema === "healthmd.query_response" ? members(withoutHistory(response, true)) : fields;
    for (const key of ["schema", "schema_version", "message"]) visible.delete(key);
    renderFields(visible, 0);
  } else {
    renderValue(response, 0);
  }
  const disclosures = new Set<string>();
  for (const page of pages) {
    const disclosure = disclosureFor?.(page);
    if (disclosure === undefined) throw Error("Native query history disclosure unavailable.");
    disclosures.add(disclosure);
  }
  if (disclosures.size) {
    section("Historical access (separate from capture coverage)");
    for (const disclosure of [...disclosures].sort(compareStrings)) wrap(disclosure, 2);
  }
  return finish(false, { titleStyle });
}
