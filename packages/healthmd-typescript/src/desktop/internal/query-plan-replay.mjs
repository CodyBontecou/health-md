import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { normalizeQueryInvocation } from '../../operations/internal/query-invocation.js';
import { canonical } from './native-query.js';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { isDirectQueryOperation } from '../query-discovery.js';

const maximumBytes = 2 * 1024 * 1024;

export async function replayQueryPlan(frame) {
  if (frame.role !== 'mcp_query_plan_replay' || frame.version !== 1 || Object.keys(frame).length !== 4 ||
      !isDirectQueryOperation(frame.operation)) throw Error('invalid native query plan request');
  const arguments_ = await losslessJson.parse(decodePrivateBase64(frame.arguments, maximumBytes),
    { maximumBytes, yieldToHost });
  if (!arguments_.ok) throw Error('invalid native query arguments');
  const parsed = normalizeQueryInvocation(frame.operation, arguments_.value);
  if (!parsed.ok) throw Error('query plan refused');
  const { query, detailLevel, allPages } = parsed.invocation;
  const plan = await canonical({ kind: 'object', entries: [
    { key: 'query', value: query },
    { key: 'detailLevel', value: { kind: 'string', value: detailLevel } },
    { key: 'allPages', value: { kind: 'boolean', value: allPages } },
  ] }, yieldToHost);
  if (plan.length > maximumBytes) throw Error('query plan exceeds limit');
  return { plan: Buffer.from(plan).toString('base64') };
}
