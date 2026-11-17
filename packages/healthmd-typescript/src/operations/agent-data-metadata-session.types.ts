import type { NativeAgentDataCatalogPort } from './agent-data-catalog.types.js';
import type { NativeAgentDataArtifactsPort } from './agent-data-artifacts.types.js';
import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
/** Existing native metadata views; no new paths, SQL, payload or credential authority. */
export interface NativeAgentDataMetadataPort extends NativeAgentDataCatalogPort, NativeAgentDataArtifactsPort {}
export interface AgentDataMetadataSession {
  catalog(page: AgentDataCatalogCursorPage): Promise<AgentDataCatalogCursorResult>;
  artifacts(page: AgentDataCatalogCursorPage): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
