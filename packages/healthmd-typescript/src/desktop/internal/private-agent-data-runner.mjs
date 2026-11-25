import { createHash } from 'node:crypto';
import { openAgentDataSessionConformance } from '../agent-data-catalog-conformance.js';
import { decodePrivateBase64 as decode, readPrivateJsonFrames } from './private-json-frames.mjs';

const limit = 4 * Math.ceil((64 * 1024 * 1024) / 3) + 4096;

function projectIngestPreparation(result) {
  if (result.kind !== 'upload') return result;
  return {
    kind: result.kind,
    manifestSha256: result.manifest.sha256,
    manifestByteCount: result.manifest.byteCount,
    artifactSha256: createHash('sha256').update(result.artifact).digest('hex'),
    artifactByteCount: result.artifact.byteLength,
  };
}

async function run() {
  if (process.argv.length !== 2 || process.permission === undefined) throw Error('native permission boundary required');
  const lines = readPrivateJsonFrames(process.stdin, limit);
  const receive = async () => {
    const next = await lines.next();
    if (next.done) throw Error('invalid private input');
    const value = next.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid private frame');
    return value;
  };
  const send = value => new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve());
  });
  const call = async (method, fields = {}) => {
    await send({ method, ...fields });
    const reply = await receive();
    if (Object.keys(reply).length !== 1 || !Object.hasOwn(reply, 'value')) throw Error('invalid private reply');
    return reply.value;
  };

  const tokens = new WeakMap();
  const nativeCapability = token => {
    if (typeof token !== 'string') throw Error('invalid native capability');
    const capability = Object.freeze(Object.create(null));
    tokens.set(capability, token);
    return capability;
  };
  const load = async method => {
    const snapshot = await call(method);
    if (snapshot.status === 'success' && Array.isArray(snapshot.artifacts)) {
      const artifacts = snapshot.artifacts.map(artifact => ({ ...artifact, capability: nativeCapability(artifact.capability) }));
      if (method !== 'records') return { ...snapshot, artifacts };
      const records = snapshot.records.map(record => ({
        ...record, lineCapability: record.lineCapability === null ? null : nativeCapability(record.lineCapability),
      }));
      return { ...snapshot, artifacts, records };
    }
    return snapshot;
  };
  const port = {
    loadGrant: () => call('grant'), loadSnapshot: () => load('catalog'),
    loadArtifactsSnapshot: () => load('artifacts'), loadRecordsSnapshot: () => load('records'),
    async readVerifiedArtifact(capability) {
      const token = tokens.get(capability);
      if (token === undefined) return { status: 'failure', reason: 'index_invalid' };
      const result = await call('read', { token });
      return result.status === 'success' ? { status: 'success', bytes: decode(result.bytes, 64 * 1024 * 1024) } : result;
    },
    async readVerifiedArtifactChunk(capability, offset, maximumBytes) {
      const token = tokens.get(capability);
      if (token === undefined) return { status: 'failure', reason: 'index_invalid' };
      const result = await call('read_chunk', { token, offset: String(offset), maximumBytes });
      return result.status === 'success'
        ? { status: 'success', bytes: decode(result.bytes, maximumBytes), totalByteCount: result.totalByteCount }
        : result;
    },
    async readVerifiedNdjsonRecord(artifact, capability) {
      const artifactToken = tokens.get(artifact), lineToken = tokens.get(capability);
      if (artifactToken === undefined || lineToken === undefined) return { status: 'failure', reason: 'index_invalid' };
      const result = await call('read_ndjson_record', { artifactToken, lineToken });
      return result.status === 'success' ? { status: 'success', bytes: decode(result.bytes, 2_097_152) } : result;
    },
  };
  const sha = {
    async create() { return createHash('sha256'); },
    async update(hash, bytes) { hash.update(bytes); },
    async finish(hash) { return hash.digest('hex'); },
    async discard() {},
  };
  const mac = {
    async create() { return Object.freeze({}); },
    async sign(_handle, bytes) { return decode(await call('sign', { bytes: Buffer.from(bytes).toString('base64') }), 32); },
    async verify(_handle, bytes, signature) {
      return call('verify', { bytes: Buffer.from(bytes).toString('base64'), signature: Buffer.from(signature).toString('base64') });
    },
    async close() {},
  };

  let session;
  try {
    const probe = await receive();
    if (Object.keys(probe).length !== 1 || probe.probe !== 1) throw Error('invalid native probe');
    await send({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
    const initial = await receive();
    if (initial.role === 'mcp_export_result_replay' || initial.role === 'mcp_query_result_replay' ||
        initial.role === 'mcp_query_plan_replay') {
      const replay = initial.role === 'mcp_query_plan_replay' ? (await import('./query-plan-replay.mjs')).replayQueryPlan
        : initial.role === 'mcp_export_result_replay' ? (await import('./export-result-replay.mjs')).replayExportResult
          : (await import('./query-result-replay.mjs')).replayQueryResult;
      await send(await replay(initial));
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'direct_query_replay') {
      const human = initial.version === 2;
      const expectedKeys = human ? 5 : 4;
      if ((!human && initial.version !== 1) || Object.keys(initial).length !== expectedKeys ||
          (!human && Object.hasOwn(initial, 'presentation')) || !Array.isArray(initial.argv) ||
          !initial.argv.every(word => typeof word === 'string') || !Array.isArray(initial.pages) ||
          initial.pages.length === 0 || initial.pages.length > 64) throw Error('invalid native query replay');
      const presentation = initial.presentation;
      if (human && (!presentation || Object.keys(presentation).length !== 3 ||
          typeof presentation.terminal !== 'boolean' || typeof presentation.color !== 'boolean' ||
          (presentation.columns !== null && typeof presentation.columns !== 'string'))) {
        throw Error('invalid native query presentation');
      }
      const { runClosedDesktopCli } = await import('../closed-host.js');
      const argv = Object.freeze(initial.argv);
      const digest = createHash('sha256');
      let consumed = 0, stdoutBytes = 0, stderrBytes = 0;
      const exit = await runClosedDesktopCli(argv, {
        stdout: {
          isTTY: human && presentation.terminal,
          write(chunk) { stdoutBytes += Buffer.byteLength(chunk); digest.update(chunk); },
        },
        stderr: { write(chunk) { stderrBytes += Buffer.byteLength(chunk); } },
        ...(human ? { presentation: {
          color: presentation.color,
          ...(presentation.columns === null ? {} : { columns: presentation.columns }),
        } } : {}),
      }, {
        directQuery: Object.freeze({
          schema: 'healthmd.native_desktop_query', schemaVersion: 1, argv,
          async queryValidatedPage(query, detail) {
            const recorded = initial.pages[consumed];
            if (!recorded || Object.keys(recorded).length !== (human ? 4 : 3) || detail !== recorded.detail ||
                (human && typeof recorded.historyDisclosure !== 'string') ||
                !Buffer.from(query).equals(decode(recorded.query, 2_097_152))) {
              throw Error('unmatched native query replay');
            }
            const response = decode(recorded.response, 2_097_152);
            consumed++;
            return { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
              queryJsonUtf8: query, responseJsonUtf8: response,
              ...(human ? { historyDisclosure: recorded.historyDisclosure } : {}) };
          },
        }),
      });
      await send({ exit, stdoutBytes, stdoutSha256: digest.digest('hex'), stderrBytes, consumed });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'direct_trust_result_compare') {
      const { replayDirectTrustResult } = await import('./direct-trust-result-replay.mjs');
      await send(await replayDirectTrustResult(initial));
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'direct_v1_job_status_replay' || initial.role === 'direct_v2_job_status_replay' ||
        initial.role === 'direct_source_status_compare' || initial.role === 'direct_bound_cancellation_compare' ||
        initial.role === 'direct_bound_resume_compare') {
      const source = initial.role === 'direct_source_status_compare';
      const cancel = initial.role === 'direct_bound_cancellation_compare';
      const resume = initial.role === 'direct_bound_resume_compare';
      const version = initial.role === 'direct_v1_job_status_replay' ? 1 : 2;
      const { argv, view, presentation } = initial;
      if (initial.version !== 1 || Object.keys(initial).length !== 5 || !Array.isArray(argv) ||
          argv.length > 16 || !argv.every(word => typeof word === 'string' && word.length <= 512) ||
          !view || (!source && typeof view.jobId !== 'string') ||
          ((source || cancel || resume) && Buffer.byteLength(JSON.stringify(initial)) > 8192) ||
          !presentation || Object.keys(presentation).length !== 3 ||
          typeof presentation.terminal !== 'boolean' || typeof presentation.color !== 'boolean' ||
          (presentation.columns !== null && typeof presentation.columns !== 'string')) {
        throw Error('invalid native command comparison');
      }
      const { runClosedDesktopCli } = await import('../closed-host.js');
      const digest = createHash('sha256');
      let consumed = 0, stdoutBytes = 0, stderrBytes = 0;
      const frozenArgv = Object.freeze(argv);
      const read = async () => {
        if (++consumed !== 1) throw Error('native command view already consumed');
        return view;
      };
      const binding = { schemaVersion: 1, argv: frozenArgv };
      const capabilities = {};
      if (source) {
        capabilities.directSourceStatus = Object.freeze({
          ...binding, schema: 'healthmd.native_direct_source_status', readBoundSourceStatus: read,
        });
      } else if (cancel) {
        capabilities.directCancellation = Object.freeze({
          ...binding, schema: 'healthmd.native_direct_cancellation', jobId: view.jobId, readBoundCancellation: read,
        });
      } else if (resume) {
        capabilities.directResume = Object.freeze({
          ...binding, schema: 'healthmd.native_direct_resume', jobId: view.jobId, readBoundResume: read,
        });
      } else {
        capabilities[version === 1 ? 'directV1JobStatus' : 'directV2JobStatus'] = Object.freeze({
          ...binding, schema: `healthmd.native_direct_v${version}_job_status`, jobId: view.jobId, readBoundJobStatus: read,
        });
      }
      const exit = await runClosedDesktopCli(frozenArgv, {
        stdout: {
          isTTY: presentation.terminal,
          write(chunk) { stdoutBytes += Buffer.byteLength(chunk); digest.update(chunk); },
        },
        stderr: { write(chunk) { stderrBytes += Buffer.byteLength(chunk); } },
        presentation: {
          color: presentation.color,
          ...(presentation.columns === null ? {} : { columns: presentation.columns }),
        },
      }, capabilities);
      await send({ exit, stdoutBytes, stdoutSha256: digest.digest('hex'), stderrBytes, consumed });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'direct_export_invocation_compare') {
      if (Buffer.byteLength(JSON.stringify(initial)) > 131072) throw Error('invalid native export comparison size');
      const { replayDirectExportInvocation } = await import('./direct-export-invocation-replay.js');
      await send(await replayDirectExportInvocation(initial,
        async bytes => createHash('sha256').update(bytes).digest('hex'), async () => {}));
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'direct_cancellation_compare') {
      const { replayDirectCancellation } = await import('./direct-cancel.js');
      const result = replayDirectCancellation(initial);
      await send({ exit: result.exitCode, stdoutBytes: Buffer.byteLength(result.stdout),
        stdoutSha256: createHash('sha256').update(result.stdout).digest('hex'), stderrBytes: 0 });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'codex_setup_configuration_compare') {
      const { replayCodexSetup } = await import('./codex-setup-plan.js');
      const { serializeDesktopJson } = await import('../json.js');
      const { settings, receipt } = replayCodexSetup(initial);
      const summary = text => ({ bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') });
      await send({ settings: summary(serializeDesktopJson(settings)), stdout: summary(serializeDesktopJson(receipt, 2) + '\n') });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'codex_source_selection_compare') {
      const { replayCodexSourceSelection } = await import('./codex-source-selection.js');
      const { serializeDesktopJson } = await import('../json.js');
      const result = serializeDesktopJson(replayCodexSourceSelection(initial));
      await send({ bytes: Buffer.byteLength(result), sha256: createHash('sha256').update(result).digest('hex') });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.role === 'oauth_discovery_compare') {
      const { replayOAuthDiscovery } = await import('./oauth-discovery-response.js');
      const { serializeDesktopJson } = await import('../json.js');
      const response = serializeDesktopJson(replayOAuthDiscovery(initial));
      await send({ bytes: Buffer.byteLength(response), sha256: createHash('sha256').update(response).digest('hex') });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && initial.role === 'committed_ingest' && Object.keys(initial).length === 2) {
      const { projectAgentDataGatewayReceipt } = await import('./agent-data-gateway-receipt.js');
      const frame = await receive();
      if (Object.keys(frame).length !== 6 || !['local', 'gateway'].includes(frame.surface) ||
          !['complete', 'finalized_partial', 'integrity_refusal', 'manifest_refusal', 'artifact_unavailable'].includes(frame.role)) {
        throw Error('invalid native ingest observation');
      }
      const receipt = await projectAgentDataGatewayReceipt({ ...frame, manifest: decode(frame.manifest, 1_048_576) });
      await send({ receipt });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && ['raw_ingest_index_compare', 'daily_ingest_index_compare',
      'source_index_compare'].includes(initial.role) &&
        Object.keys(initial).length === 2) {
      const frame = await receive();
      const hash = async bytes => createHash('sha256').update(bytes).digest('hex');
      const yieldToHost = async () => {};
      let result;
      if (initial.role === 'source_index_compare') {
        if (Object.keys(frame).length !== 3 || typeof frame.artifact !== 'string' ||
            typeof frame.relativePath !== 'string' || Buffer.byteLength(frame.relativePath) > 4096 ||
            !['json', 'ndjson'].includes(frame.sourceFormat)) throw Error('invalid source index observation');
        const { deriveAgentDataSourceIndex } = await import('../../operations/agent-data-source-index.js');
        result = await deriveAgentDataSourceIndex(frame.relativePath, frame.sourceFormat,
          decode(frame.artifact, 4 * 1_048_576), hash, yieldToHost);
      } else {
        if (Object.keys(frame).length !== 3 || typeof frame.manifest !== 'string' || typeof frame.artifact !== 'string' ||
            !['json', 'ndjson', 'unsupported'].includes(frame.sourceFormat)) throw Error('invalid ingest index observation');
        const { decodeAgentDataIngestManifest } = await import('../../operations/agent-data-ingest-manifest.js');
        const derive = initial.role === 'raw_ingest_index_compare'
          ? (await import('../../operations/agent-data-raw-ingest-index.js')).deriveRawAgentDataIngestIndex
          : (await import('../../operations/agent-data-daily-ingest-index.js')).deriveDailyAgentDataIngestIndex;
        const parsed = await decodeAgentDataIngestManifest(decode(frame.manifest, 1_048_576), 'local', yieldToHost);
        if (parsed.status !== 'valid') throw Error('invalid ingest index manifest');
        result = await derive(parsed.manifest, decode(frame.artifact, 4 * 1_048_576), frame.sourceFormat, hash, yieldToHost);
      }
      if (result.status === 'indexed') {
        result.records.sort((left, right) => left.record_id < right.record_id ? -1 :
          left.record_id > right.record_id ? 1 : 0);
      }
      await send(result);
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && initial.role === 'import_bookkeeping_compare' && Object.keys(initial).length === 2) {
      const { planAgentDataImport } = await import('../../operations/agent-data-import-bookkeeping.js');
      const frame = await receive();
      if (Object.keys(frame).length !== 2 || !Object.hasOwn(frame, 'candidates') || !Object.hasOwn(frame, 'preimage')) {
        throw Error('invalid native directory import observation');
      }
      await send(await planAgentDataImport(frame.candidates, frame.preimage,
        async bytes => createHash('sha256').update(bytes).digest('hex')));
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && initial.role === 'ingest_promotion_compare' && Object.keys(initial).length === 2) {
      const { decodeAgentDataIngestManifest } = await import('../../operations/agent-data-ingest-manifest.js');
      const { planAgentDataIngestPromotion } = await import('../../operations/agent-data-ingest-promotion.js');
      const frame = await receive();
      if (Object.keys(frame).length !== 2 || typeof frame.manifest !== 'string' ||
          !Array.isArray(frame.preimage) || frame.preimage.length > 1024) {
        throw Error('invalid native ingest promotion observation');
      }
      const parsed = await decodeAgentDataIngestManifest(decode(frame.manifest, 1_048_576), 'local', async () => {});
      if (parsed.status !== 'valid') throw Error('invalid native ingest promotion manifest');
      await send(planAgentDataIngestPromotion(parsed.manifest, frame.preimage));
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && initial.role === 'ingest_http_head_compare' && Object.keys(initial).length === 2) {
      const { classifyAgentDataIngestListener, prepareAgentDataIngestHttpRequest } =
        await import('../../operations/agent-data-ingest-head.js');
      const frame = await receive();
      const policy = frame.policy;
      const strings = values => Array.isArray(values) && values.every(value => typeof value === 'string');
      if (!policy || Object.keys(policy).length !== 4 || typeof policy.databaseAbsolute !== 'boolean' ||
          typeof policy.bindHost !== 'string' || !strings(policy.allowedHosts) || !strings(policy.allowedOrigins) ||
          Object.keys(frame).length !== 2 || (frame.request !== null && typeof frame.request !== 'string')) {
        throw Error('invalid native ingest HTTP head observation');
      }
      if (frame.request === null) {
        await send({ listener: classifyAgentDataIngestListener(policy) });
      } else {
        const result = await prepareAgentDataIngestHttpRequest(
          decode(frame.request, 1_048_576), policy, bytes => Buffer.from(bytes).toString('utf8'), async () => {},
        );
        await send(result.kind === 'listener_refusal' ? { listener: result.listener }
          : { listener: 'loopback_configuration', result: projectIngestPreparation(result) });
      }
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (initial.version === 1 && initial.role === 'ingest_transport_compare' && Object.keys(initial).length === 2) {
      const { prepareAgentDataIngestRequest } = await import('../../operations/agent-data-ingest-transport.js');
      const frame = await receive();
      if (Object.keys(frame).length !== 4 || typeof frame.method !== 'string' ||
          typeof frame.path !== 'string' || typeof frame.body !== 'string' || !Array.isArray(frame.headers) ||
          !frame.headers.every(pair => Array.isArray(pair) && pair.length === 2 &&
            pair.every(value => typeof value === 'string'))) {
        throw Error('invalid native ingest transport observation');
      }
      let readLength = null;
      const result = await prepareAgentDataIngestRequest({
        method: frame.method, path: frame.path, headers: frame.headers,
        async readBody(length) {
          readLength = length;
          // The private witness needs at most a capped synthetic framing prefix.
          const bytes = decode(frame.body, 2 * 1_048_576);
          return bytes.byteLength < length ? undefined : bytes.subarray(0, length);
        },
      }, async () => {});
      await send({ ...projectIngestPreparation(result), readLength });
      const close = await receive();
      if (Object.keys(close).length !== 1 || close.close !== true) throw Error('invalid native close');
      return;
    }
    if (Object.keys(initial).length !== 3 || initial.version !== 2 ||
      !['directory', 'database', 'object_store'].includes(initial.backing) || typeof initial.productVersion !== 'string') {
      throw Error('invalid native session');
    }
    session = await openAgentDataSessionConformance(port, sha, mac, initial.productVersion, 'incumbent', initial.backing);
    await send({ ready: 1 });
    for (;;) {
      const frame = await receive();
      if (Object.keys(frame).length !== 1) throw Error('invalid private command');
      if (frame.close === true) return;
      const result = await session.handle(decode(frame.request, 1048576));
      await send({ reply: result === undefined ? null : Buffer.from(result).toString('base64') });
    }
  } finally {
    try {
      await lines.return();
    } finally {
      await session?.close();
    }
  }
}

try {
  await run();
} catch {
  process.stderr.write('Private Agent Data runner unavailable.\n');
  process.exitCode = 2;
}
