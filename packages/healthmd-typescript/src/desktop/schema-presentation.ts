import { serializeDesktopJson, type DesktopOutput } from "./json.js";
import type { ToolDeclaration } from "../operations/schema.js";

type Schema = Readonly<{
  properties?: Readonly<Record<string, Property>>;
  required?: readonly string[];
}>;
type Property = Readonly<{
  type?: string | readonly string[];
  enum?: readonly unknown[];
  oneOf?: unknown;
  description?: string;
  default?: unknown;
}>;
type Tool = ToolDeclaration & Readonly<{ description?: string; inputSchema?: Schema }>;
type Catalog = { schema: "healthmd.mcp_tool_catalog"; tools: readonly Tool[] } |
  { schema: "healthmd.mcp_tool_schema"; tool: Tool };

function inline(value: unknown): string {
  if (value === null) return "None";
  if (value === true) return "Yes";
  if (value === false) return "No";
  if (Array.isArray(value)) return value.map(inline).join(", ");
  return typeof value === "object" ? serializeDesktopJson(value) : String(value);
}

function describeType(property: Property): string | undefined {
  if (property.enum) return property.enum.map(inline).join(" | ");
  if (typeof property.type === "string") return property.type;
  if (property.type) return property.type.join(" | ");
  if (Object.hasOwn(property, "oneOf")) return "object";
}

function colorize(lines: readonly string[], error: boolean): string {
  return lines.map((line, index) => {
    const previous = lines[index - 1];
    const next = lines[index + 1];
    let style: string | undefined;
    if (index === 0) style = error ? "\x1b[1m\x1b[91m" : "\x1b[1m\x1b[96m";
    else if (index === 1) style = "\x1b[2m\x1b[90m";
    else if (line && previous === "" && next?.startsWith(" ") && !line.startsWith(" ")) style = "\x1b[1m\x1b[94m";
    else if (line.startsWith("  ") && line.trimStart().startsWith("healthmd ")) style = "\x1b[92m";
    else if (line.startsWith("  ") && line.trimStart().startsWith("healthmd_")) style = "\x1b[96m";
    return style ? style + line + "\x1b[0m" : line;
  }).join("\n");
}

/** Human presentation of the generated offline declarations and validation failures. */
export function renderSchemaPresentation(
  document: unknown, presentation?: DesktopOutput["presentation"],
  failure?: Readonly<{ message: string; description: string; acceptedArguments?: readonly string[] }>,
): string {
  const text = presentation?.columns ?? "";
  const columns = /^\+?[0-9]+$/u.test(text) && Number(text) >= 40 ? Number(text) : 100;
  const lines: string[] = [];
  function wrap(text: string | undefined, indent = 0) {
    if (!text) return;
    let line = "";
    const width = Math.max(30, columns - indent);
    for (const word of text.split(/\p{White_Space}+/u).filter(Boolean)) {
      if (line && [...line].length + 1 + [...word].length > width) {
        lines.push(" ".repeat(indent) + line);
        line = "";
      }
      line += (line ? " " : "") + word;
    }
    if (line) lines.push(" ".repeat(indent) + line);
  }
  function heading(title: string) {
    lines.push(title, "=".repeat(Math.min(72, [...title].length)), "");
  }
  function section(title: string) {
    if (lines.at(-1) !== "") lines.push("");
    lines.push(title);
  }

  const catalog = document as Catalog;
  if (failure !== undefined) {
    heading("Error: Invalid request");
    wrap(failure.message);
    lines.push("Code: invalid_request");
    if (failure.acceptedArguments?.length) {
      section("Accepted arguments");
      for (const argument of failure.acceptedArguments) lines.push("  - " + argument);
    }
    section("Next steps");
    lines.push("  healthmd mcp schema --help");
    wrap(failure.description, 4);
    section("Help");
    lines.push("  healthmd mcp schema --help");
    section("Machine-readable output");
    lines.push("  healthmd mcp schema --json");
  } else if (catalog.schema === "healthmd.mcp_tool_catalog") {
    heading("Available MCP tools");
    for (const tool of catalog.tools) {
      lines.push("  " + tool.name);
      const description = tool.description;
      const end = description?.indexOf(". ") ?? -1;
      wrap(end < 0 ? description : description?.slice(0, end + 1), 4);
      const required = tool.inputSchema?.required;
      if (required?.length) wrap("Required: " + required.join(", "), 4);
      lines.push("");
    }
    section("Inspect a tool");
    lines.push("  healthmd mcp schema healthmd_sleep_sessions");
    section("Machine-readable catalog");
    lines.push("  healthmd mcp schema --json");
  } else {
    const { name, description, inputSchema } = catalog.tool;
    heading(name);
    wrap(description);
    const properties = inputSchema?.properties;
    if (properties) {
      section("Arguments");
      for (const key of Object.keys(properties).sort()) {
        const property = properties[key]!;
        const kind = describeType(property);
        lines.push("  " + key + (inputSchema.required?.includes(key) ? " (required)" : "") + (kind === undefined ? "" : "  " + kind));
        wrap(property.description, 4);
        if (Object.hasOwn(property, "default")) wrap("Default: " + inline(property.default), 4);
      }
    }
    section("Machine-readable schema");
    lines.push("  healthmd mcp schema " + name + " --json");
  }

  return (presentation?.color ? colorize(lines, failure !== undefined) : lines.join("\n")) + "\n";
}
