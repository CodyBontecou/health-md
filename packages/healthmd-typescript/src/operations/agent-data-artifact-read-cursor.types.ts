import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
export interface AgentDataArtifactReadCursorContext {
  artifactRead(page: AgentDataCatalogCursorPage, artifactId: string): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
