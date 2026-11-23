import type { NativeAgentDataBacking } from './agent-data-catalog.types.js';
import type { NativeValueSha256Port } from './agent-data-record-read.types.js';
import type { NativeCursorMacPort } from './agent-data-cursor.types.js';
import type { AgentDataRecordsSession, NativeAgentDataRecordsSessionPort } from './agent-data-records-session.types.js';
import { openRecordsSessionOwner } from './internal/records-session-owner.js';
/** Preserves the existing records-session contract and retained native owner. */
export async function openAgentDataRecordsSession(source: NativeAgentDataRecordsSessionPort, sha: NativeValueSha256Port, mac: NativeCursorMacPort, backing: NativeAgentDataBacking = 'database'): Promise<AgentDataRecordsSession> {
  return (await openRecordsSessionOwner(source, sha, mac, backing)).context;
}
