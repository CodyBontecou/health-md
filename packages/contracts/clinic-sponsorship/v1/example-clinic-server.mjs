// Reference for the clinic's own patient API (daily-connection.md, "The clinic's own server").
// In memory, fictional data, Node only: read it to build yours, or run it for local QA.
//   CLINIC_SERVER_KEY=<32-128 of A-Za-z0-9_-> node example-clinic-server.mjs   (port 8795, base path /healthmd/)
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const REFERENCE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/, TYPE = /^[a-z0-9_.]{1,64}$/, TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const sha = value => createHash('sha256').update(value).digest();
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
const types = (value, min) => Array.isArray(value) && value.length >= min && value.length <= 512 && new Set(value).size === value.length && value.every(x => typeof x === 'string' && TYPE.test(x));
class Refused extends Error { constructor(status, code) { super(code); this.status = status; } }
const need = (ok, status = 400, code = 'invalid_request') => { if (!ok) throw new Refused(status, code); };

/** The signed ring for `POST <wakeService>/wake/request` (contract.md, "Clinic sync requests"). */
export function wakeRequest({ wakeId, wakeKey }, nonce = randomBytes(16).toString('hex'), timestamp = new Date().toISOString().replace(/\.\d+Z$/, 'Z')) {
  const hmac = createHmac('sha256', sha(Buffer.from(wakeKey, 'base64url'))).update(`healthmd.wake.v1${nonce}${timestamp}`).digest('hex');
  return { wakeId, nonce, timestamp, hmac };
}

/** `staffKey`: the clinic's key for its own server. `pagesOrigin`: where the clinic pages run. */
export function createClinicServer({ staffKey, pagesOrigin = 'https://clinics.healthmd.app', base = '/healthmd/', now = Date.now,
  wakeService = 'https://healthmd-wake.costream.workers.dev' }) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(staffKey ?? '')) throw new Error('staffKey required');
  const patients = new Map();   // reference -> row; use your own patient table instead
  const labs = new Map();       // reference -> Map(result id -> { exportedAt, result })
  const doorbells = new Map();  // reference -> { wakeId, wakeKey }; the key is a secret, store it encrypted
  const view = ({ requestKeyHash, uploadKeyHash, ...row }) => row;
  const hash = key => createHash('sha256').update(key).digest('hex');
  /** Call this from your upload endpoint when health data arrives. */
  const received = reference => { const row = patients.get(reference); if (row) row.lastReceivedAt = new Date(now()).toISOString(); };

  /** Which patient an upload belongs to: the reference, or null for a key you don't know (answer 401). */
  const patientForUpload = key => [...patients.values()].find(x => x.uploadKeyHash === hash(key))?.reference ?? null;

  /** The phone's "Allow refresh requests" switch: on hands you a key for asking, off takes it back. No health data. */
  function doorbell(reference, { type, version, action, wakeId, wakeKey, wakeService: service }) {
    need(type === 'healthmd.clinic_sync_doorbell' && version === 1 && /^[A-Za-z0-9_-]{1,128}$/.test(wakeId ?? ''));
    if (action === 'revoke') { if (doorbells.get(reference)?.wakeId === wakeId) doorbells.delete(reference); return; }
    // Only ring the service you expect, never an address a message names.
    need(action === 'enroll' && service === wakeService && /^[A-Za-z0-9_-]{43}$/.test(wakeKey ?? ''));
    doorbells.set(reference, { wakeId, wakeKey });   // the newest one replaces the last
  }

  /** Lab results: one per id, the latest message wins; a withdrawn one replaces the value you hold. Absence deletes nothing. */
  function labResults(reference, { type, version, exported_at: exportedAt, results }) {
    need(type === 'healthmd.clinic_lab_results' && version === 1 && Number.isFinite(Date.parse(exportedAt)) && Array.isArray(results) && results.length <= 2000
      && results.every(x => x && /^[A-Za-z0-9_-]{22}$/.test(x.id)));
    const held = labs.get(reference) ?? new Map();
    for (const result of results) if (!(Date.parse(held.get(result.id)?.exportedAt) > Date.parse(exportedAt))) held.set(result.id, { exportedAt, result });
    labs.set(reference, held);
  }

  /** Ask one patient's phone for fresh data. `true` means asked, not sent: the data arrives later as a normal upload,
   *  on iPhone only after the patient taps. `false`: requests are off. Throws when the service refuses (429: too often). */
  async function askForFreshData(reference) {
    const held = doorbells.get(reference);
    if (!held) return false;
    const res = await fetch(`${wakeService}/wake/request`, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(wakeRequest(held)) });
    if (res.status === 404) { if (doorbells.get(reference) === held) doorbells.delete(reference); return false; }   // the patient turned it off
    if (!res.ok) throw new Error(`wake service answered ${res.status}`);
    return true;
  }

  function save(reference, body) {
    const known = ['name', 'birthDate', 'recordID', 'request', 'requestKeyHash', 'uploadKeyHash'];
    need(Object.keys(body).every(k => known.includes(k)));
    const row = { reference, name: null, birthDate: null, recordID: null, request: null, selection: null, lastReceivedAt: null, requestKeyHash: null, uploadKeyHash: null, ...patients.get(reference) };
    if ('name' in body) { need(text(body.name, 200)); row.name = body.name; }
    if ('birthDate' in body) { need(body.birthDate === null || /^\d{4}-\d\d-\d\d$/.test(body.birthDate)); row.birthDate = body.birthDate; }
    if ('recordID' in body) { need(body.recordID === null || text(body.recordID, 100)); row.recordID = body.recordID; }
    if ('request' in body) {
      need(body.request && types(body.request.types, 1) && TIME.test(body.request.sendAt));
      const { types: list, sendAt } = body.request, before = row.request;
      const same = before && before.sendAt === sendAt && before.types.length === list.length && list.every(x => before.types.includes(x));
      if (!same) row.request = { revision: (before?.revision ?? 0) + 1, types: list, sendAt };
    }
    for (const [field, code] of [['requestKeyHash', 'request_key_set'], ['uploadKeyHash', 'upload_key_set']]) if (field in body) {
      need(/^[0-9a-f]{64}$/.test(body[field]));
      need(!row[field] || row[field] === body[field], 409, code);
      row[field] = body[field];
    }
    patients.set(reference, row);
    return view(row);
  }

  async function handle(method, path, bearer, body) {
    if (path === 'patients' || path.startsWith('patients/')) {
      need(timingSafeEqual(sha(bearer), sha(staffKey)), 401, 'unauthorized');
      if (method === 'GET' && path === 'patients') return { patients: [...patients.values()].map(view) };
      const reference = path.slice(9);
      need(method === 'PUT' && REFERENCE.test(reference), 404, 'not_found');
      return { patient: save(reference, await body()) };
    }
    // The phone: its key was made from the invitation code, and you stored only the key's SHA-256.
    const row = [...patients.values()].find(x => x.requestKeyHash === hash(bearer));
    need(row && row.request, 401, 'unauthorized');
    if (method === 'GET' && path === 'request') return { request: row.request };
    if (method === 'PUT' && path === 'selection') {
      const { requestRevision, types: list, declined, sendAt, platform, ...rest } = await body();
      need(!Object.keys(rest).length && Number.isSafeInteger(requestRevision) && requestRevision >= 1 && requestRevision <= row.request.revision && types(list, 0) && types(declined, 0) && !declined.some(x => list.includes(x)) && TIME.test(sendAt) && ['ios', 'android'].includes(platform));
      row.selection = { requestRevision, types: list, declined, sendAt, platform };
      return { ok: true };
    }
    throw new Refused(404, 'not_found');
  }

  const server = createServer(async (req, res) => {
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
    // Only the clinic pages may read this from a browser.
    if (req.headers.origin === pagesOrigin) Object.assign(headers, { 'Access-Control-Allow-Origin': pagesOrigin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, PUT', 'Access-Control-Max-Age': '600' });
    const reply = (status, value) => { res.writeHead(status, headers); res.end(value === undefined ? undefined : JSON.stringify(value)); };
    try {
      if (req.method === 'OPTIONS') return reply(204);
      const url = new URL(req.url, 'http://localhost');
      const body = async (max = 32768) => {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; need(size <= max, 413, 'request_too_large'); chunks.push(chunk); }
        let value; try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { }
        need(value && typeof value === 'object' && !Array.isArray(value));
        return value;
      };
      if (req.method === 'POST' && url.pathname === '/upload') {   // the endpoint in the clinic's grant
        const reference = patientForUpload(/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
        need(reference, 401, 'unauthorized');
        if (req.headers['x-healthmd-message'] === 'clinic-sync-doorbell.v1') {   // a control message, not health data
          doorbell(reference, await body());
          return reply(200, { ok: true });
        }
        if (req.headers['x-healthmd-message'] === 'clinic-lab-results.v1') {
          labResults(reference, await body(4 * 1024 * 1024));
          received(reference);
          return reply(200, { ok: true });
        }
        let size = 0;
        for await (const chunk of req) { size += chunk.length; need(size <= 64 * 1024 * 1024, 413, 'request_too_large'); }
        // Store the body with this patient before answering 2xx; this example discards it. The same day can arrive
        // twice: keep one record per patient and date, the one with the latest exported_at (daily-connection.md).
        received(reference);
        return reply(200, { ok: true });
      }
      need(url.pathname.startsWith(base) && !url.search, 404, 'not_found');
      const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization ?? '')?.[1];
      need(bearer, 401, 'unauthorized');
      reply(200, await handle(req.method, url.pathname.slice(base.length), bearer, body));
    } catch (error) { reply(error instanceof Refused ? error.status : 500, { error: error instanceof Refused ? error.message : 'internal_error' }); }
  });
  return { server, patients, labs, received, save, patientForUpload, askForFreshData };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server } = createClinicServer({ staffKey: process.env.CLINIC_SERVER_KEY, pagesOrigin: process.env.CLINIC_PAGES_ORIGIN });
  server.listen(Number(process.env.PORT || 8795), '127.0.0.1', () => console.log(`Example clinic server: http://127.0.0.1:${server.address().port}/healthmd/`));
}
