/** The reviewed, generated operation declaration. No host authority is available here. */
export type ToolDeclaration = Readonly<{ name: string; [key: string]: unknown }>;

export class SchemaLookupError extends Error {
  readonly code = "invalid_request";

  constructor() {
    super("The requested fixed MCP tool is unavailable. Run `healthmd mcp schema` (or `healthmd mcp schema --data`) to list the supported tools.");
    this.name = "SchemaLookupError";
  }
}

/** Offline discovery for the frozen LocalDirect catalog; does not dispatch operations. */
export function toolCatalog(tools: readonly ToolDeclaration[], name?: string): unknown {
  const guidance = {
    typed_tools_are_preferred: true,
    sleep_tool: "healthmd_sleep_sessions",
    workout_tool: "healthmd_workouts",
    metric_series_tool: "healthmd_metric_chart",
    note: "MCP tools and `healthmd query <operation> --arguments <JSON>` use this same registry. The shell `healthmd extract` command returns a different canonical projection.",
  };
  if (name !== undefined) {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) throw new SchemaLookupError();
    return { schema: "healthmd.mcp_tool_schema", schema_version: 1, guidance, tool };
  }
  return { schema: "healthmd.mcp_tool_catalog", schema_version: 1, guidance, tools };
}
