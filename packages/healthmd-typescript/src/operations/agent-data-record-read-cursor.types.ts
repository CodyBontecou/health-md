import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
export interface AgentDataRecordReadCursorContext {
  recordRead(page: AgentDataCatalogCursorPage, recordId: string): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
