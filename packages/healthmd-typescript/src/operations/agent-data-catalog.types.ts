import type { JsonValue } from "../encoding/types.js";
export type NativeAgentDataBacking = "database" | "directory" | "object_store";
/** Native host configuration is private; no paths, SQL or payload columns cross this port. */
export interface NativeAgentDataCatalogPort {
  loadGrant(): Promise<unknown>;
  loadSnapshot(): Promise<unknown>;
}
export interface NativeAgentDataCatalogRecord {
  readonly metricIdsJson: string;
  readonly sourceId: string;
  readonly detailLevel: string;
  readonly ownerDate: string | null;
  readonly startTime: string | null;
  readonly endTime: string | null;
}
export interface NativeAgentDataCatalogSnapshot {
  readonly status: "success";
  readonly schema: "healthmd.native_agent_data_catalog_snapshot";
  readonly schemaVersion: 1;
  readonly backing: NativeAgentDataBacking;
  readonly indexRevision: string;
  readonly records: readonly NativeAgentDataCatalogRecord[];
}
export interface NativeAgentDataGrant {
  readonly status: "success";
  readonly grantJson: string;
}
/** Offset is supplied only by a qualified cursor decoder; cursor crypto stays native. */
export interface AgentDataCatalogPage {
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly offset: bigint;
}
export interface AgentDataCatalogPageResult {
  readonly indexRevision: string;
  readonly items: readonly JsonValue[];
  readonly nextOffset: bigint | null;
}
export interface AgentDataCatalogContext {
  catalog(page: AgentDataCatalogPage): Promise<AgentDataCatalogPageResult>;
}

/** Internal native-store admission tags, never public backend error codes. */
export type NativeAgentDataStoreReason = "database_unavailable" | "database_missing" | "store_metadata_invalid" | "grant_unavailable"
  | "grant_invalid_json" | "grant_too_large" | "database_not_healthmd"
  | "database_newer" | "index_invalid";
export interface NativeAgentDataStoreFailure {
  readonly status: "failure";
  readonly reason: NativeAgentDataStoreReason;
}
