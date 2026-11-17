import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
export interface AgentDataArtifactsCursorContext {
  artifacts(page: AgentDataCatalogCursorPage): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
