import { dataCatalog } from "../generated/data-catalog.js";
import { directCatalog } from "../generated/direct-catalog.js";

/** The reviewed, generated operation declaration. No host authority is available here. */
export type ToolDeclaration = Readonly<{ name: string; [key: string]: unknown }>;
export type CatalogProfile = "local_direct" | "data_read_only";
export type SurfaceCatalogProfile = CatalogProfile | "local_read_only" | "remote_read_only";

// A new local operation needs explicit review before it can appear on either read-only surface.
const readOnlyNames = new Set([
  "healthmd_status", "healthmd_doctor", "healthmd_capabilities", "healthmd_metrics",
  "healthmd_metric_chart", "healthmd_sleep_sessions", "healthmd_training_alignment", "healthmd_workouts",
  "healthmd_coverage", "healthmd_compare_periods", "healthmd_training_evidence", "healthmd_query",
  "healthmd_evidence_packet",
]);
const readOnlyCapabilities =
  "List read-only direct-query, evidence, visualization, and pagination capabilities. This surface exposes no pairing or export jobs.";
const readOnlyDoctor = {
  local_read_only:
    "Diagnose paired foreground iPhone query readiness. If unpaired, run `healthmd direct pair` outside MCP; pairing and export jobs are unavailable in this read-only surface.",
  remote_read_only:
    "Diagnose paired foreground iPhone query readiness. If unpaired, ask the server operator to pair its source outside MCP; pairing and export jobs are unavailable in this read-only surface.",
} as const;

export class SchemaLookupError extends Error {
  readonly code = "invalid_request";

  constructor() {
    super("The requested fixed MCP tool is unavailable. Run `healthmd mcp schema` (or `healthmd mcp schema --data`) to list the supported tools.");
    this.name = "SchemaLookupError";
  }
}

/** Select the fixed, offline declarations for a surface without selecting a transport. */
export function catalogDeclarations(profile: SurfaceCatalogProfile): readonly ToolDeclaration[] {
  let tools: readonly ToolDeclaration[];
  switch (profile) {
    case "local_direct":
      tools = directCatalog;
      break;
    case "data_read_only":
      tools = dataCatalog;
      break;
    case "local_read_only":
    case "remote_read_only":
      tools = directCatalog.filter(tool => readOnlyNames.has(tool.name)).map(tool => {
        if (tool.name === "healthmd_doctor") return { ...tool, description: readOnlyDoctor[profile] };
        if (tool.name === "healthmd_capabilities") return { ...tool, description: readOnlyCapabilities };
        return tool;
      });
      break;
    default: throw new SchemaLookupError();
  }
  // Generated declarations are JSON. A caller must not be able to edit later catalog responses.
  return JSON.parse(JSON.stringify(tools)) as readonly ToolDeclaration[];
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

/** Use only the declarations admitted by the selected surface for offline discovery. */
export function fixedToolCatalog(profile: SurfaceCatalogProfile, name?: string): unknown {
  return toolCatalog(catalogDeclarations(profile), name, profile === "data_read_only" ? profile : "local_direct");
}
