import type { AgentDataCatalogPageResult } from './agent-data-catalog.types.js';
/** Fixed native HMAC-SHA256; key bytes and algorithms never cross this port. */
export interface NativeCursorMacPort {
  /** Open only after configured grant and source index admission. */
  create(): Promise<unknown>;
  sign(handle: unknown, payload: Uint8Array): Promise<Uint8Array>;
  verify(handle: unknown, payload: Uint8Array, signature: Uint8Array): Promise<boolean>;
  close(handle: unknown): Promise<void>;
}
export interface AgentDataCatalogCursorPage {
  readonly maxItems: number;
  readonly maxBytes: number;
  readonly cursor: string | null;
}
export interface AgentDataCatalogCursorResult extends AgentDataCatalogPageResult {
  readonly nextCursor: string | null;
}
/** A request-owned guard that throws when work should stop at the next safe boundary. */
export type AgentDataQueryCheckpoint = () => void;
export interface AgentDataCatalogCursorContext {
  catalog(page: AgentDataCatalogCursorPage): Promise<AgentDataCatalogCursorResult>;
  close(): Promise<void>;
}
