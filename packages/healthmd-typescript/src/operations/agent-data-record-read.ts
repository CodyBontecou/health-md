import { openAgentDataGrant, nativeObject, scalar, AgentDataCatalogFailure } from './internal/agent-data.js';
import { loadRecordsSnapshot } from './internal/records.js';
import { recordReadFromSnapshot } from './internal/record-read.js';
import type { NativeAgentDataRecordsPort } from './agent-data-records.types.js';
import type { AgentDataRecordReadContext, NativeValueSha256Port } from './agent-data-record-read.types.js';
const fail = (code: string, message: string): never => { throw new AgentDataCatalogFailure(code, message, 'query'); };
/** Native-only verified source projection with a separately owned standard SHA-256 port. */
export async function openAgentDataRecordRead(source: NativeAgentDataRecordsPort, sha256: NativeValueSha256Port): Promise<AgentDataRecordReadContext> {
  const grant = await openAgentDataGrant(source);
  await loadRecordsSnapshot(source, 'open');
  return {
    async recordRead(page, recordId) {
      let maxBytes: number, offset: bigint, id: string;
      try {
        const p = nativeObject(page, ['maxItems', 'maxBytes', 'offset']);
        if (typeof p.maxItems !== 'number' || !Number.isInteger(p.maxItems) || p.maxItems < 1 || p.maxItems > 1000 ||
            typeof p.maxBytes !== 'number' || !Number.isInteger(p.maxBytes) || p.maxBytes < 1 || p.maxBytes > 1048576 ||
            typeof p.offset !== 'bigint' || p.offset < 0n || p.offset > 18446744073709551615n) throw Error('shape');
        maxBytes = p.maxBytes; offset = p.offset; id = scalar(recordId);
        if (!/^[0-9a-f]{64}$/.test(id)) throw Error('shape');
      } catch { return fail('query_arguments', 'invalid agent data record read query'); }
      const current = await loadRecordsSnapshot(source, 'query');
      return recordReadFromSnapshot(source, sha256, grant, current, { maxBytes, offset }, id);
    },
  };
}
