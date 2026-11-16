/** The reviewed, generated operation declaration. No host authority is available here. */
export type ToolDeclaration = Readonly<{ name: string; [key: string]: unknown }>;
export type CatalogProfile = "local_direct" | "data_read_only";

export class SchemaLookupError extends Error {
  readonly code = "invalid_request";

  constructor() {
    super("The requested fixed MCP tool is unavailable. Run `healthmd mcp schema` (or `healthmd mcp schema --data`) to list the supported tools.");
    this.name = "SchemaLookupError";
  }
}

/** Offline discovery for one injected frozen catalog; does not dispatch operations or open stores. */
export function toolCatalog(
  tools: readonly ToolDeclaration[], name?: string, profile: CatalogProfile = "local_direct",
): unknown {
  if (profile !== "local_direct" && profile !== "data_read_only") throw new SchemaLookupError();
  // Select guidance only. Each profile has its own source-generated declarations; never infer
  // Agent Data schemas by filtering, renaming or widening the direct-device declarations.
  const guidance = profile === "data_read_only" ? {
    data_only: true,
    discovery_tool: "healthmd_data_catalog",
    records_tool: "healthmd_data_records",
    note: "This surface exposes only data permitted by one configured Agent Data grant. Health.md does not interpret the returned records.",
  } : {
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
