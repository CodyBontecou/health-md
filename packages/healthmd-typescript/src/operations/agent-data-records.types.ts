import type { JsonValue } from '../encoding/types.js';
import type { NativeAgentDataBacking, AgentDataCatalogPage, AgentDataCatalogPageResult, NativeAgentDataCatalogRecord } from './agent-data-catalog.types.js';
/** Private native configured-store authority. Callers never supply SQL or paths. */
export interface NativeAgentDataRecordsPort {
  loadGrant(): Promise<unknown>;
  loadRecordsSnapshot(): Promise<unknown>;
  readVerifiedArtifact(capability: unknown): Promise<unknown>;
  readVerifiedNdjsonRecord?(artifact: unknown, capability: unknown): Promise<unknown>;
}
export interface NativeAgentDataIndexedRecord extends NativeAgentDataCatalogRecord {
  readonly recordId: string;
  readonly artifactId: string;
  readonly locatorType: string;
  readonly locatorValue: string;
  readonly sourceSchema: string;
  /** Original nullable signed SQLite integer, exact decimal text. */
  readonly sourceSchemaVersion: string | null;
  readonly captureStatus: string;
  readonly lineCapability?: object | null;
}
export interface NativeAgentDataArtifact {
  readonly artifactId: string;
  readonly byteCount: string;
  /** Native object identity bound to this store and snapshot, never serialized. */
  readonly capability: unknown;
}
export interface NativeAgentDataRecordsSnapshot {
  readonly status: 'success';
  readonly schema: 'healthmd.native_agent_data_records_snapshot';
  readonly schemaVersion: 1;
  readonly backing: NativeAgentDataBacking;
  readonly indexRevision: string;
  readonly records: readonly NativeAgentDataIndexedRecord[];
  readonly artifacts: readonly NativeAgentDataArtifact[];
}
export type NativeAgentDataVerifiedArtifact =
  | { readonly status: 'success'; readonly bytes: Uint8Array }
  | { readonly status: 'failure'; readonly reason: 'index_invalid' | 'store_corrupt' | 'source_changed' };
export interface AgentDataRecordsContext {
  /** Query contains only metrics/sources/dates/times/detail_level; no page/cursor. */
  records(page: AgentDataCatalogPage, query: JsonValue): Promise<AgentDataCatalogPageResult>;
}
