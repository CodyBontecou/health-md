import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult, AgentDataQueryCheckpoint } from './agent-data-cursor.types.js';
import type { AgentDataRecordsSession } from './agent-data-records-session.types.js';
/** Five existing stored-data operations share one admitted native owner. */
export interface AgentDataSession extends AgentDataRecordsSession {
  recordRead(page: AgentDataCatalogCursorPage, recordId: string, checkpoint?: AgentDataQueryCheckpoint): Promise<AgentDataCatalogCursorResult>;
  artifactRead(page: AgentDataCatalogCursorPage, artifactId: string, checkpoint?: AgentDataQueryCheckpoint): Promise<AgentDataCatalogCursorResult>;
}
