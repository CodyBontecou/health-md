import type { AgentDataCatalogCursorPage, AgentDataCatalogCursorResult } from './agent-data-cursor.types.js';
/** First qualified records scope: all available metrics/sources/dates/times, common detail. */
export interface AgentDataAllCommonRecordsCursorContext {
  records(page: AgentDataCatalogCursorPage): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
