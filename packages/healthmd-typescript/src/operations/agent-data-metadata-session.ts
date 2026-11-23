import type { NativeAgentDataBacking } from './agent-data-catalog.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort } from './agent-data-cursor.types.js';
import type { AgentDataMetadataSession, NativeAgentDataMetadataPort } from './agent-data-metadata-session.types.js';
import { openMetadataSessionOwner } from './internal/metadata-session-owner.js';
/** Existing metadata contract; ownership remains private and shared. */
export async function openAgentDataMetadataSession(source: NativeAgentDataMetadataPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort, backing: NativeAgentDataBacking = 'database'): Promise<AgentDataMetadataSession> {
  return (await openMetadataSessionOwner(source, sha, mac, backing)).context;
}
