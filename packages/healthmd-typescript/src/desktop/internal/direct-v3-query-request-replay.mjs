import { createHash } from 'node:crypto';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { prepareDirectV3QueryRequest } from '../../protocol/direct-v3-query-request.js';
import { inspectDirectV3QueryReply } from '../../protocol/direct-v3-query-response.js';
import { losslessJson } from '../../encoding/json.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';

function hasFields(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
}

const i32 = value => Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647;
const list = (value, check) => Array.isArray(value) && value.every(check);
const text = value => typeof value === 'string';
const uuid = value => text(value) && value.length === 36 &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

function peerShape(peer) {
  if (!hasFields(peer, ['platform', 'protocolVersions', 'query']) ||
      !text(peer.platform) || !list(peer.protocolVersions, i32)) return false;
  const query = peer.query;
  return query === null || (
    hasFields(query, ['schemaVersions', 'operations', 'detailLevels', 'maximumPageItems', 'maximumPageBytes', 'supportsEvidenceValues']) &&
    list(query.schemaVersions, i32) && list(query.operations, text) && list(query.detailLevels, text) &&
    i32(query.maximumPageItems) && i32(query.maximumPageBytes) && typeof query.supportsEvidenceValues === 'boolean'
  );
}

export async function replayDirectV3QueryRequest(frame) {
  if (!hasFields(frame, ['version', 'role', 'requestId', 'createdAt', 'detailLevel', 'query', 'peer']) ||
      frame.version !== 1 || frame.role !== 'direct_v3_query_request_compare' || !peerShape(frame.peer) ||
      !text(frame.requestId) || !text(frame.createdAt) || !text(frame.detailLevel)) {
    throw Error('invalid native v3 request');
  }
  const { requestId, createdAt, detailLevel, peer } = frame;
  const query = decodePrivateBase64(frame.query, 2 * 1_048_576);
  const plan = await prepareDirectV3QueryRequest({ requestId, createdAt, detailLevel, query }, peer, yieldToHost);
  if (!plan) return { admitted: false };
  return { admitted: true, maximumItems: plan.maximumItems, maximumBytes: plan.maximumBytes,
    wireBytes: plan.wire.length, wireSha256: createHash('sha256').update(plan.wire).digest('hex') };
}

export async function replayDirectV3QueryReply(frame, context) {
  if (!hasFields(frame, ['version', 'role', 'requestId', 'maximumItems', 'maximumBytes', 'wire']) ||
      (frame.version !== 1 && frame.version !== 2) || frame.role !== 'direct_v3_query_reply_compare' || !text(frame.requestId) ||
      !i32(frame.maximumItems) || !i32(frame.maximumBytes)) {
    throw Error('invalid native v3 reply');
  }
  const maximumBytes = 2 * 1_048_576;
  const wire = decodePrivateBase64(frame.wire, maximumBytes);
  let history;
  if (frame.version === 2) {
    if (!hasFields(context, ['query', 'trustedPeer', 'source']) || !uuid(context.trustedPeer) || !uuid(context.source)) {
      throw Error('invalid native v3 binding');
    }
    const parsed = await losslessJson.parse(decodePrivateBase64(context.query, maximumBytes), { maximumBytes, yieldToHost });
    if (!parsed.ok || parsed.value.kind !== 'object') throw Error('invalid native v3 history query');
    history = { query: parsed.value, trustedPeer: context.trustedPeer, source: context.source };
  } else if (context !== undefined) throw Error('unexpected native v3 binding');
  return inspectDirectV3QueryReply(wire, frame.requestId, frame.maximumItems, frame.maximumBytes, yieldToHost, history);
}
