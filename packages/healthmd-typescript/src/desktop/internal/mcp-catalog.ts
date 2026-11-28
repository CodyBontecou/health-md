import { catalogDeclarations, type SurfaceCatalogProfile, type ToolDeclaration } from '../../operations/schema.js';

export const queryVisualizationUri = 'ui://healthmd/query-visualization-v1';
export const pairingQrUri = 'ui://healthmd/pairing-qr-v1';
export const localReadOnlyInstructions =
  "Use this local read-only Health.md surface for readiness and typed queries only. Pair the iPhone outside this MCP session with `healthmd direct pair`; pairing and file-export tools are unavailable here. Keep Health.md foreground on the paired iPhone. Prefer healthmd_sleep_sessions for sleep, healthmd_workouts for workouts, and healthmd_metric_chart for metric series. Queries use only the authenticated direct iPhone channel; no Health.md cloud or Mac app is required.";

const toolsWithoutApps = new Set([
  'healthmd_status', 'healthmd_doctor', 'healthmd_capabilities', 'healthmd_metrics', 'healthmd_pairing_status',
]);

/** The admitted catalog only. Apps negotiation never adds tools to a surface. */
export function mcpToolDeclarations(
  profile: SurfaceCatalogProfile, appsNegotiated: boolean,
): readonly ToolDeclaration[] {
  const tools = catalogDeclarations(profile);
  if (!appsNegotiated || profile === 'data_read_only') return tools;
  return tools.map(tool => {
    if (toolsWithoutApps.has(tool.name)) return tool;
    const resourceUri = tool.name === 'healthmd_pairing_start' ? pairingQrUri : queryVisualizationUri;
    const metadata = tool._meta;
    const existing = typeof metadata === 'object' && metadata !== null ? metadata : {};
    return { ...tool, _meta: { ...existing, ui: { resourceUri, visibility: ['model'] } } };
  });
}
