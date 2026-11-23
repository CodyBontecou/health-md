import type { JsonValue } from '../encoding/types.js';
import type { AgentDataMetadataSession, NativeAgentDataMetadataPort } from './agent-data-metadata-session.types.js';
import type { NativeAgentDataRecordsPort } from './agent-data-records.types.js';
import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult, AgentDataQueryCheckpoint } from './agent-data-cursor.types.js';
/** Existing native views only; no additional filesystem or credential authority. */
export interface NativeAgentDataRecordsSessionPort extends NativeAgentDataMetadataPort, NativeAgentDataRecordsPort {}
export interface AgentDataRecordsSession extends AgentDataMetadataSession {
  records(page: AgentDataCatalogCursorPage, query: JsonValue, checkpoint?: AgentDataQueryCheckpoint): Promise<AgentDataCatalogCursorResult>;
}
