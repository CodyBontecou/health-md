import type { AgentDataCatalogPage, AgentDataCatalogPageResult } from './agent-data-catalog.types.js';
/** Native standard SHA-256, scoped to the owning host session. No file/key authority. */
export interface NativeValueSha256Port {
  create(): Promise<unknown>;
  /** Each update is owned bytes, at most 65536 bytes. */
  update(handle: unknown, bytes: Uint8Array): Promise<void>;
  /** Consumes the handle and returns 64 lowercase hex bytes. */
  finish(handle: unknown): Promise<string>;
  discard(handle: unknown): Promise<void>;
}
export interface AgentDataRecordReadContext {
  recordRead(page: AgentDataCatalogPage, recordId: string): Promise<AgentDataCatalogPageResult>;
}
