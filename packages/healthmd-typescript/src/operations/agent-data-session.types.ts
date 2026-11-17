import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
import type { AgentDataRecordsSession } from './agent-data-records-session.types.js';
/** Five existing stored-data operations share one admitted native owner. */
export interface AgentDataSession extends AgentDataRecordsSession {
  recordRead(page: AgentDataCatalogCursorPage, recordId: string): Promise<AgentDataCatalogCursorResult>;
  artifactRead(page: AgentDataCatalogCursorPage, artifactId: string): Promise<AgentDataCatalogCursorResult>;
}
