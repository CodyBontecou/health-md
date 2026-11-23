import type { NativeAgentDataBacking, AgentDataCatalogPage, AgentDataCatalogPageResult } from './agent-data-catalog.types.js';
/** Existing native verified-artifact authority with a separate raw metadata view. */
export interface NativeAgentDataArtifactsPort {
  loadGrant(): Promise<unknown>;
  loadArtifactsSnapshot(): Promise<unknown>;
  readVerifiedArtifact(capability: unknown): Promise<unknown>;
  /** Verify the stored artifact and return only the requested byte window. */
  readVerifiedArtifactChunk?(capability: unknown, offset: bigint, maximumBytes: number): Promise<unknown>;
}
export interface NativeAgentDataArtifactMetadata {
  readonly artifactId: string;
  readonly byteCountRaw: string;
  readonly mediaType: string;
  readonly physicalFormatRaw: string;
  readonly captureStatus: string;
  readonly recordCountRaw: string;
  readonly schemasRaw: readonly { readonly schema: string; readonly schemaVersionRaw: string | null }[];
  readonly detailLevelsRaw: readonly string[];
  readonly capability: unknown;
}
export interface NativeAgentDataArtifactsSnapshot {
  readonly status: 'success';
  readonly schema: 'healthmd.native_agent_data_artifacts_snapshot';
  readonly schemaVersion: 1;
  readonly backing: NativeAgentDataBacking;
  readonly indexRevision: string;
  /** Owning SQLite artifact_id order; schema rows retain position order. */
  readonly artifacts: readonly NativeAgentDataArtifactMetadata[];
}
export interface AgentDataArtifactsContext {
  artifacts(page: AgentDataCatalogPage): Promise<AgentDataCatalogPageResult>;
  artifactRead(page: AgentDataCatalogPage, artifactId: string): Promise<AgentDataCatalogPageResult>;
}
