import type { DesktopOutput } from "./json.js";
import type { ToolDeclaration } from "../operations/schema.js";
import { firstSentence, terminalPresentation, type PresentationSchema } from "./internal/structured-presentation.js";

type Tool = ToolDeclaration & Readonly<{ description?: string; inputSchema?: PresentationSchema }>;
type Catalog = { schema: "healthmd.mcp_tool_catalog"; tools: readonly Tool[] } |
  { schema: "healthmd.mcp_tool_schema"; tool: Tool };

/** Human presentation of the generated offline declarations and validation failures. */
export function renderSchemaPresentation(
  document: unknown, presentation?: DesktopOutput["presentation"],
  failure?: Readonly<{ message: string; description: string; acceptedArguments?: readonly string[] }>,
): string {
  const { lines, wrap, heading, section, schemaArguments, finish } = terminalPresentation(presentation);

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
      if (tool.description !== undefined) wrap(firstSentence(tool.description), 4);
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
    schemaArguments(inputSchema);
    section("Machine-readable schema");
    lines.push("  healthmd mcp schema " + name + " --json");
  }

  return finish(failure !== undefined);
}
