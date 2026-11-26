import { createHash } from 'node:crypto';
import { ndjsonLine } from '../../operations/internal/records.js';
import { artifactFormat } from './agent-data-filesystem.mjs';
import { openAgentDataExternalIndex } from './agent-data-external-cache.mjs';
import { buildAgentDataExternalIndex, externalSourceFingerprint } from './agent-data-external-index.mjs';
import { openAgentDataExternalRead } from './agent-data-external-read.mjs';
import { indexAgentDataNdjson } from './agent-data-ndjson-stream.mjs';

const maximumObjectBytes = 67_108_864n;
const maximumChunkBytes = 1_048_576;
const changed = Object.freeze({ status: 'failure', reason: 'source_changed' });
const invalid = Object.freeze({ status: 'failure', reason: 'index_invalid' });

export async function scanAgentDataObjects(store) {
  const candidates = [];
  for await (const page of store.listPages()) {
    for (const row of page) {
      if (!row.key.startsWith(store.prefix)) continue;
      const relativePath = row.key.slice(store.prefix.length);
      const format = artifactFormat(relativePath.split('/').filter(part => part !== '.').join('/'));
      if (format === 'unsupported') continue;
      if (Buffer.byteLength(relativePath) > 4096) throw Error('an Agent Data artifact key exceeds the supported bound');
      if (candidates.length >= 10_000) throw Error('the object store contains too many candidate objects');
      const candidate = {
        relativePath, format, byteCount: row.size, modifiedNanos: row.modifiedNanos,
        async read() {
          if (row.size > maximumObjectBytes) return;
          const bytes = await store.get(relativePath);
          if (BigInt(bytes.length) === row.size) return bytes;
        },
      };
      if (format === 'ndjson') {
        candidate.indexNdjson = async () => {
          if (row.size > maximumObjectBytes) return;
          try {
            return await store.stream(relativePath, row.size, body => indexAgentDataNdjson(relativePath, row.size, body));
          } catch { return undefined; }
        };
      }
      candidates.push(candidate);
    }
  }
  return externalSourceFingerprint(candidates, 'object-store');
}

function openObjectBytes(store) {
  let verified = new Map();
  let pending = new Map();
  async function verify(artifact) {
    const id = artifact.artifact_id;
    if (verified.has(id)) return verified.get(id);
    if (pending.has(id)) return pending.get(id);
    const targets = verified;
    const requests = pending;
    const request = (async () => {
      try {
        if (artifact.byte_count > maximumObjectBytes || await store.head(artifact.relative_path) !== artifact.byte_count) return;
        const bytes = await store.get(artifact.relative_path);
        if (BigInt(bytes.length) !== artifact.byte_count || createHash('sha256').update(bytes).digest('hex') !== id) return;
        if (targets.size >= 4) targets.clear();
        targets.set(id, bytes);
        return bytes;
      } catch { return undefined; }
    })().finally(() => requests.delete(id));
    requests.set(id, request);
    return request;
  }
  return {
    clear() { verified = new Map(); pending = new Map(); },
    async whole(artifact) {
      if (artifact.byte_count > maximumObjectBytes) return invalid;
      const bytes = await verify(artifact);
      return bytes ? { status: 'success', bytes: Buffer.from(bytes) } : changed;
    },
    async chunk(artifact, offset, maximumBytes) {
      if (!Number.isInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > maximumChunkBytes) return invalid;
      const bytes = await verify(artifact);
      if (!bytes) return changed;
      if (offset < 0n || offset > BigInt(bytes.length)) return { status: 'failure', reason: 'cursor_invalid' };
      const start = Number(offset);
      return { status: 'success', bytes: Buffer.from(bytes.subarray(start, start + maximumBytes)), totalByteCount: String(bytes.length) };
    },
    async line(artifact, number) {
      const bytes = await verify(artifact);
      if (!bytes) return changed;
      try { return { status: 'success', bytes: Buffer.from(ndjsonLine(bytes, number)) }; }
      catch { return changed; }
    },
  };
}

export async function openAgentDataObjectRead(store, grantJson, openCache) {
  try {
    return await openAgentDataExternalRead('object_store', grantJson, async () => {
      const byteSource = openObjectBytes(store);
      const scan = () => scanAgentDataObjects(store);
      const index = await openAgentDataExternalIndex(scan, admitted =>
        buildAgentDataExternalIndex(admitted, scan, 'the object store changed during indexing'),
      await openCache(), () => byteSource.clear());
      return { index, byteSource, close: () => { byteSource.clear(); store.close(); } };
    });
  } catch (error) {
    store.close();
    throw error;
  }
}
