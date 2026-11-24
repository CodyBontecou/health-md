import { setImmediate as yieldToHost } from 'node:timers/promises';
import { losslessJson } from '../../encoding/json.js';
import { agentDataHttpBodyLimit } from './agent-data-http-policy.mjs';
import { encodeStreamableHttpValue } from './agent-data-http-listener.mjs';
import { decodePrivateBase64 } from './private-json-frames.mjs';
import { compareNativeMetricChart } from './metric-chart-observer.mjs';
import { isDirectQueryOperation } from '../query-discovery.js';
import { compareNativeQueryResult } from './query-result-replay.mjs';

export const oauthReadFrameLimit = 4 * Math.ceil(agentDataHttpBodyLimit / 3) + 16 * 1024;
const maximumCalls = 32;
const unavailable = Object.freeze({ kind: 'unavailable' });

/** Connect only to the inherited native owner's private pipes. */
export function openNativeOAuthReadBridge(frames, writeLine, { compareQueries = false } = {}) {
  let sequence = 0;
  let stopped = false;
  let writes = Promise.resolve();
  const pending = new Map();

  function settleAll() {
    stopped = true;
    for (const { resolve } of pending.values()) resolve(unavailable);
    pending.clear();
  }

  function send(frame) {
    const line = JSON.stringify(frame) + '\n';
    if (Buffer.byteLength(line) > oauthReadFrameLimit + 1) return Promise.reject(Error('invalid private remote read frame'));
    const sent = writes.then(() => writeLine(line));
    writes = sent.catch(settleAll);
    return sent;
  }

  const done = (async () => {
    try {
      for await (const frame of frames) {
        if (!frame || !Number.isInteger(frame.id)) throw Error();
        const call = pending.get(frame.id);
        if (!call) throw Error();
        const compareChart = frame.compareMetricChart === true;
        const compareQuery = frame.compareQueryResult === true;
        const compare = compareChart || compareQuery;
        let reply;
        if (frame.kind === 'result' && Object.keys(frame).length === (compare ? 4 : 3)) {
          if (!Object.hasOwn(frame, 'bytes') || compareChart && (call.tool !== 'healthmd_metric_chart' || call.apps) ||
              compareQuery && (!compareQueries || !isDirectQueryOperation(call.tool))) throw Error();
          const decoded = decodePrivateBase64(frame.bytes, agentDataHttpBodyLimit);
          const parsed = await losslessJson.parse(decoded, { maximumBytes: agentDataHttpBodyLimit, yieldToHost });
          if (!parsed.ok) throw Error();
          reply = { kind: 'result', value: parsed.value };
        } else if (Object.keys(frame).length === 2 &&
            ['unavailable', 'invalid_arguments', 'response_limit'].includes(frame.kind)) {
          reply = { kind: frame.kind };
        } else {
          throw Error();
        }
        pending.delete(frame.id);
        call.resolve(reply);
        if (compare && reply.kind === 'result') {
          // Resolve the native reply before scheduling independent presentation.
          void yieldToHost().then(async () => {
            const outcome = stopped || call.cancel.requested ? 'unavailable'
              : compareChart ? await compareNativeMetricChart(reply.value, call.cancel)
                : await compareNativeQueryResult(call.tool, call.apps, reply.value, call.cancel);
            const kind = compareChart ? 'metric_chart_comparison' : 'query_result_comparison';
            if (!stopped) await send({ kind, id: frame.id, outcome });
          }).catch(settleAll);
        }
      }
      return !stopped && pending.size === 0;
    } catch {
      return false;
    } finally {
      settleAll();
    }
  })();

  return {
    done,
    async readOnly({ tool, args, caller, sessionId, apps, cancel }) {
      const argumentBytes = await encodeStreamableHttpValue(args);
      if (stopped || cancel.requested || pending.size >= maximumCalls || sequence === 0xffffffff) return unavailable;
      const id = ++sequence;
      const result = Promise.withResolvers();
      pending.set(id, { resolve: result.resolve, tool, apps, cancel });
      const sent = send({ kind: 'call', id, tool, caller, sessionId, apps, arguments: argumentBytes.toString('base64') });
      void cancel.whenRequested.then(() => {
        if (!stopped && pending.has(id)) return send({ kind: 'cancel', id });
      }).catch(settleAll);
      try { await sent; }
      catch {
        settleAll();
      }
      return result.promise;
    },
    async close() {
      if (stopped) return;
      settleAll();
      await send({ kind: 'close' });
    },
  };
}
