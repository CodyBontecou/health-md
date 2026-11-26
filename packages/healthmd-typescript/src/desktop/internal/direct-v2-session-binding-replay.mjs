import { createHash } from 'node:crypto';
import { exactScalars } from '../../encoding/numbers.js';
import { assessDirectV2SessionBinding } from '../../protocol/direct-v2-session-binding.js';

function hasFields(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
}

const text = value => typeof value === 'string';
const digest = value => text(value) && value.length === 64 && /^[0-9a-f]{64}$/.test(value);

async function runDirectV2SessionBinding(input, exactBody, maximumRequestBytes) {
  const id = value => text(value) && value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
  const scope = value => value === null || value === 1;
  const product = value => ['generated_files_v1', 'android_provider_native_snapshot_v1', 'android_daily_records_v1'].includes(value);
  const peer = value => hasFields(value, ['source_installation_id', 'destination_installation_id']) &&
    id(value.source_installation_id) && id(value.destination_installation_id);
  const exact = value => hasFields(value, ['request', 'accepted', 'session', 'nanos']) &&
    [value.request, value.accepted, value.session].every(exactBody) &&
    Array.isArray(value.nanos) && value.nanos.length === 4 &&
    value.nanos.every(n => Number.isInteger(n) && n >= 0 && n < 2_000_000_000);
  let valid = false;
  if (hasFields(input, ['phase', 'scope', 'requestBody', 'job', 'source', 'product', 'accepted', 'session']) &&
      input.phase === 'initial' && scope(input.scope) && text(input.requestBody) &&
      input.requestBody.length > 0 && Buffer.byteLength(input.requestBody) <= maximumRequestBytes &&
      id(input.job) && id(input.source) && product(input.product)) {
    const { accepted, session } = input;
    valid = hasFields(accepted, ['job', 'product', 'peer', 'fingerprint']) &&
      id(accepted.job) && product(accepted.product) && peer(accepted.peer) && text(accepted.fingerprint) &&
      hasFields(session, ['job', 'peer', 'fingerprint', 'targetBytes']) &&
      id(session.job) && peer(session.peer) && text(session.fingerprint) &&
      typeof session.targetBytes === 'string' && exactScalars.parseU64(session.targetBytes) !== undefined;
  } else if (hasFields(input, ['phase', 'scope', 'candidate', 'saved']) &&
      input.phase === 'reopen' && scope(input.scope) && exact(input.candidate)) {
    const saved = input.saved;
    valid = hasFields(saved, ['scope', 'version', 'exact']) && scope(saved.scope) &&
      Number.isInteger(saved.version) && saved.version >= 0 && saved.version <= 65_535 && exact(saved.exact);
  }
  if (!valid) throw Error('invalid native v2 session binding facts');
  return assessDirectV2SessionBinding(input, async bytes => createHash('sha256').update(bytes).digest('hex'));
}

export async function admitDirectV2LiveSession(facts, requestBody) {
  const maximumRequestBytes = 2 * 1024 * 1024;
  if (!hasFields(facts, ['initial', 'retained']) || facts.initial?.phase !== 'initial' ||
      (facts.retained !== null && facts.retained?.phase !== 'reopen')) return false;
  const initial = await runDirectV2SessionBinding({ ...facts.initial, requestBody }, digest, maximumRequestBytes);
  if (initial.action !== 'admit') return false;
  if (facts.retained === null) return true;
  if (facts.retained.scope !== facts.initial.scope ||
      facts.retained.candidate?.request !== facts.initial.session.fingerprint) return false;
  const retained = await runDirectV2SessionBinding(facts.retained, digest, maximumRequestBytes);
  return retained.action === 'reuse' || retained.action === 'upgrade';
}

export async function replayDirectV2SessionBinding(frame) {
  if (!hasFields(frame, ['version', 'role', 'checks']) || frame.version !== 1 ||
      frame.role !== 'direct_v2_session_binding_compare' ||
      !Array.isArray(frame.checks) || frame.checks.length === 0 || frame.checks.length > 64) {
    throw Error('invalid native v2 session binding frame');
  }
  const body = value => text(value) && value.length > 0 && Buffer.byteLength(value) <= 128 * 1024;
  const actions = [];
  for (const input of frame.checks) actions.push(await runDirectV2SessionBinding(input, body, 128 * 1024));
  return { actions };
}
