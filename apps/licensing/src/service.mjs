import { createHash, createPrivateKey, randomBytes, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
const millis = value => Number.isSafeInteger(value) && value >= 0;
export const DEFAULT_INVITATION_BASE_URL = 'https://healthmd.app/c/';
/** Every data type a clinic may ask for or a patient may send (generated from the shared metric registry). */
const DATA_TYPES = JSON.parse(readFileSync(new URL('../clinic-web/data-types.json', import.meta.url), 'utf8')).types.map(x => x.id);
const KNOWN_TYPES = new Set(DATA_TYPES);
const HANDLE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
/** Start of the UTC day: the finest time licensing keeps about when a phone checked in. */
const startOfDay = ms => ms - (ms % DAY);
/** A random 8-character reference the clinic records in its own system; never a name. */
function newHandle() {
  const bytes = randomBytes(8);
  const chars = [...bytes].map(b => HANDLE_ALPHABET[b % HANDLE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value, required, optional = []) => plain(value) && required.every(k => Object.hasOwn(value, k)) &&
  Object.keys(value).every(k => required.includes(k) || optional.includes(k));
/** Known, unique type ids in catalogue order. */
function dataTypes(value, minimum) {
  requireThat(Array.isArray(value) && value.length >= minimum && value.length <= DATA_TYPES.length &&
    new Set(value).size === value.length && value.every(x => KNOWN_TYPES.has(x)));
  const chosen = new Set(value);
  return DATA_TYPES.filter(x => chosen.has(x));
}
function localTime(value) {
  requireThat(typeof value === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value));
  return value;
}
/** An optional https link: same rules as endpoints, at most 512 characters. Empty clears it. */
function optionalLink(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const canonical = typeof value === 'string' && value.length <= 512 ? canonicalEndpoint(value) : null;
  requireThat(canonical);
  return canonical;
}
/** What every patient of the clinic agrees to, whatever they send. A change asks all of them again. */
export function validatePolicy(policy, { loopbackAPI = false } = {}) {
  requireThat(onlyKeys(policy, ['refreshRequests'], ['api', 'returnURL']) && typeof policy.refreshRequests === 'boolean');
  const value = { refreshRequests: policy.refreshRequests };
  // Local QA only (never set by the server's configuration): the example clinic server runs without TLS on loopback.
  const local = loopbackAPI && /^http:\/\/127\.0\.0\.1:[0-9]{4,5}\/healthmd\/$/.test(policy.api ?? '');
  const api = local ? policy.api : optionalLink(policy.api), returnURL = optionalLink(policy.returnURL);
  // Base of the clinic's own patient API; routes are appended to it.
  if (api) value.api = api.endsWith('/') ? api : `${api}/`;
  if (returnURL) value.returnURL = returnURL;
  return value;
}
/** What a clinic asks one patient for. A request alone never sends anything: the patient approves it on the phone. */
export function validateRequest(request) {
  requireThat(onlyKeys(request, ['types', 'sendAt']));
  return { types: dataTypes(request.types, 1), sendAt: localTime(request.sendAt) };
}
/** What the patient chose to send, reported by the phone. No types means everything is turned off. */
export function validateSelection(selection) {
  requireThat(onlyKeys(selection, ['requestRevision', 'types', 'declined', 'sendAt', 'platform']));
  requireThat(['ios', 'android'].includes(selection.platform));
  requireThat(Number.isSafeInteger(selection.requestRevision) && selection.requestRevision >= 1);
  const types = dataTypes(selection.types, 0), declined = dataTypes(selection.declined, 0);
  requireThat(!declined.some(x => types.includes(x)));
  return { requestRevision: selection.requestRevision, types, declined,
    sendAt: localTime(selection.sendAt), platform: selection.platform };
}
/** Link to a record in the clinic's own software. The browser fills in {recordID}; licensing never sees one. */
export function validateRecordURL(value) {
  if (value === undefined || value === null || value === '') return null;
  requireThat(typeof value === 'string' && value.length <= 512 && /^[\x21-\x7e]+$/.test(value) && value.split('{recordID}').length === 2);
  let url;
  try { url = new URL(value.replace('{recordID}', 'x')); } catch { requireThat(false); }
  requireThat(url.protocol === 'https:' && !url.username && !url.password && value.indexOf('{recordID}') > value.indexOf('/', 8) && value.indexOf('/', 8) > 0);
  return value;
}

export class LicensingError extends Error {
  /** `details` are extra reply fields (never secrets or identities), e.g. the current policy on `policy_changed`. */
  constructor(status, code, details = undefined) { super(code); this.status = status; this.code = code; this.details = details; }
}
function requireThat(condition, status = 400, code = 'invalid_request') {
  if (!condition) throw new LicensingError(status, code);
}

export function canonicalEndpoint(value) {
  if (typeof value !== 'string' || /[^\x21-\x7e]/.test(value)) return null;
  const match = /^https:\/\/([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::([0-9]{1,5}))?(\/[A-Za-z0-9._~!$&'()*+,;=:@/-]*)?$/i.exec(value);
  if (!match) return null;
  const host = match[1].toLowerCase(), labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || labels.some(x => !x || x.length > 63 || x.startsWith('-') || x.endsWith('-')) || labels.every(x => /^\d+$/.test(x))) return null;
  const port = match[2] ? Number(match[2]) : 443, path = match[3] || '/';
  if (port < 1 || port > 65535 || path.includes('//') || path.split('/').some(x => x === '.' || x === '..')) return null;
  return `https://${host}${port === 443 ? '' : `:${port}`}${path}`;
}

const REVISION_3_COLUMNS = [['clinics', 'usual_request_json'], ['clinics', 'record_url'], ['invitations', 'request_json'],
  ['sponsorships', 'request_json'], ['sponsorships', 'selection_json']];

/** Rollback aid for the revision-2/3 deploy. With licensing stopped, turns a schema-2 or schema-3
 * database back into the exact schema-1 layout the previous image accepts, keeping every clinic,
 * invitation and membership with its credentials. It drops only newer data: policies
 * (policy_version stays, so phones re-consent after a later re-upgrade), requests, selections,
 * handles, invitation creation times, last-seen days and who ended a membership. Refuses any other schema version.
 */
export function downgradeSchemaToV1(databasePath) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=OFF;');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    requireThat(version === 2 || version === 3, 500, 'unsupported_database_version');
    db.exec(`BEGIN IMMEDIATE;${version === 3 ? REVISION_3_COLUMNS.map(([t, c]) => `\n      ALTER TABLE ${t} DROP COLUMN ${c};`).join('') : ''}
      DROP TRIGGER IF EXISTS policy_change_bumps_version;
      ALTER TABLE clinics DROP COLUMN policy_json;
      ALTER TABLE invitations DROP COLUMN handle;
      ALTER TABLE invitations DROP COLUMN created_at;
      ALTER TABLE sponsorships DROP COLUMN handle;
      ALTER TABLE sponsorships DROP COLUMN last_seen_day;
      ALTER TABLE sponsorships DROP COLUMN revoked_by;
      PRAGMA user_version=1; COMMIT;`);
    db.exec('PRAGMA foreign_keys=ON;');
    requireThat(db.prepare('PRAGMA quick_check').get().quick_check === 'ok' && !db.prepare('PRAGMA foreign_key_check').all().length,
      500, 'integrity_failed');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { }
    throw error;
  } finally { db.close(); }
}

/** Isolated licensing metadata only. This service never receives or forwards health exports. */
export class LicensingService {
  constructor({ databasePath, privateKey, keyID, issuer, audience = 'healthmd-clinic-access', now = Date.now,
    invitationBaseURL = DEFAULT_INVITATION_BASE_URL, loopbackAPI = false }) {
    this.loopbackAPI = loopbackAPI;
    requireThat(typeof databasePath === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(keyID));
    requireThat(typeof issuer === 'string' && issuer.startsWith('https://'));
    // Invitation links are <base>#<code>; the code stays in the fragment, so the base has no query or fragment.
    requireThat(canonicalEndpoint(invitationBaseURL) === invitationBaseURL && invitationBaseURL.endsWith('/'));
    this.invitationBaseURL = invitationBaseURL;
    this.key = createPrivateKey(privateKey);
    requireThat(this.key.asymmetricKeyType === 'ec' && this.key.asymmetricKeyDetails.namedCurve === 'prime256v1');
    this.keyID = keyID; this.issuer = issuer; this.audience = audience; this.now = now;
    this.db = new DatabaseSync(databasePath);
    try {
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      requireThat(version <= 3, 500, 'unsupported_database_version');
      this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS clinics (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL,
          destination_id TEXT NOT NULL, policy_version INTEGER NOT NULL,
          paid_through INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0,
          admin_hash TEXT NOT NULL UNIQUE);
        CREATE TABLE IF NOT EXISTS invitations (
          token_hash TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES clinics(id),
          expires_at INTEGER NOT NULL, redeemed INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS sponsorships (
          id TEXT PRIMARY KEY, clinic_id TEXT NOT NULL REFERENCES clinics(id),
          installation_id TEXT NOT NULL, refresh_hash TEXT NOT NULL UNIQUE,
          revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS sponsorship_clinic ON sponsorships(clinic_id);`);
      if (version === 0) {
        this.db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE sponsorships ADD COLUMN enrollment_invitation_hash TEXT;
          ALTER TABLE sponsorships ADD COLUMN recovery_until INTEGER;
          ALTER TABLE sponsorships ADD COLUMN revoked_at INTEGER;
          CREATE UNIQUE INDEX sponsorship_invitation ON sponsorships(enrollment_invitation_hash);
          CREATE TABLE audit (action TEXT NOT NULL, clinic_id TEXT NOT NULL, at INTEGER NOT NULL);
          PRAGMA user_version=1; COMMIT;`);
      }
      if (version <= 1) {
        this.db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE clinics ADD COLUMN policy_json TEXT;
          ALTER TABLE invitations ADD COLUMN handle TEXT;
          ALTER TABLE invitations ADD COLUMN created_at INTEGER;
          ALTER TABLE sponsorships ADD COLUMN handle TEXT;
          ALTER TABLE sponsorships ADD COLUMN last_seen_day INTEGER;
          ALTER TABLE sponsorships ADD COLUMN revoked_by TEXT;
          PRAGMA user_version=2; COMMIT;`);
      }
      if (version <= 2) {
        // Revision 3: requests per patient. An unreleased revision-2 policy has another shape, so it is
        // dropped with a new version and the clinic sets up again.
        this.db.exec(`BEGIN IMMEDIATE;
          ${REVISION_3_COLUMNS.map(([t, c]) => `ALTER TABLE ${t} ADD COLUMN ${c} TEXT;`).join('\n          ')}
          UPDATE clinics SET policy_json=NULL,policy_version=policy_version+1 WHERE policy_json IS NOT NULL;`);
        // Requests are addressed by reference, so memberships from before references get one.
        for (const { id: row } of this.db.prepare('SELECT id FROM sponsorships WHERE handle IS NULL').all())
          this.db.prepare('UPDATE sponsorships SET handle=? WHERE id=?').run(newHandle(), row);
        this.db.exec('PRAGMA user_version=3; COMMIT;');
      }
      // Consent binds the policy version: a content change without a higher version is refused
      // by the database itself, whatever code path writes it.
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS policy_change_bumps_version BEFORE UPDATE OF policy_json ON clinics
        WHEN NEW.policy_json IS NOT OLD.policy_json AND NEW.policy_version <= OLD.policy_version
        BEGIN SELECT RAISE(ABORT, 'policy_version_required'); END;`);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { }
      this.db.close(); throw error;
    }
  }

  close() { this.db.close(); }

  provisionClinic({ name, endpoint, paidThroughMilliseconds }) {
    const canonical = canonicalEndpoint(endpoint);
    requireThat(typeof name === 'string' && name.length > 0 && name.length <= 120 && !/[\x00-\x1f]/.test(name));
    requireThat(canonical && millis(paidThroughMilliseconds) && paidThroughMilliseconds > this.now());
    const clinicID = randomUUID(), destinationID = randomUUID(), adminToken = secret();
    this.db.prepare('INSERT INTO clinics(id,name,endpoint,destination_id,policy_version,paid_through,admin_hash) VALUES(?,?,?,?,1,?,?)')
      .run(clinicID, name, canonical, destinationID, paidThroughMilliseconds, hash(adminToken));
    return { clinicID, destinationID, policyVersion: 1, adminToken };
  }

  clinicAdmin(adminToken) {
    requireThat(typeof adminToken === 'string' && adminToken.length <= 128, 401, 'unauthorized');
    const clinic = this.db.prepare('SELECT * FROM clinics WHERE admin_hash=?').get(hash(adminToken));
    requireThat(clinic, 401, 'unauthorized');
    // A valid key of a suspended clinic is not a failed sign-in (it must not feed the sign-in lockout);
    // the clinic is told it is suspended instead of "wrong key".
    requireThat(!clinic.revoked, 403, 'clinic_suspended');
    return clinic;
  }

  /** `request` is what this patient is asked for (default: the clinic's usual request). A clinic with its own
   * patient API keeps requests there, so licensing stores none and refuses one. */
  createInvitation(adminToken, { request } = {}) {
    const clinic = this.clinicAdmin(adminToken), now = this.now();
    requireThat(clinic.paid_through > now, 403, 'sponsorship_inactive');
    // Nobody joins a clinic before it has set up its connection.
    requireThat(clinic.policy_json, 409, 'policy_required');
    const onClinicServer = !!JSON.parse(clinic.policy_json).api;
    requireThat(!(onClinicServer && request !== undefined), 409, 'request_on_clinic_server');
    const held = onClinicServer ? null : JSON.stringify({ revision: 1, ...(request === undefined ? JSON.parse(clinic.usual_request_json) : validateRequest(request)) });
    const invitationCode = secret(), expiresAtMilliseconds = Math.min(now + DAY, clinic.paid_through), handle = newHandle();
    this.db.prepare('INSERT INTO invitations(token_hash,clinic_id,expires_at,handle,created_at,request_json) VALUES(?,?,?,?,?,?)')
      .run(hash(invitationCode), clinic.id, expiresAtMilliseconds, handle, now, held);
    return { invitationCode, expiresAtMilliseconds, clinicName: clinic.name, handle,
      link: `${this.invitationBaseURL}#${invitationCode}` };
  }

  /** Revision 2: what a patient sees before agreeing. Creates nothing and records nothing. */
  preview({ invitationCode }) {
    requireThat(typeof invitationCode === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(invitationCode));
    const now = this.now();
    const invitation = this.db.prepare('SELECT * FROM invitations WHERE token_hash=?').get(hash(invitationCode));
    requireThat(invitation, 403, 'invitation_unavailable');
    requireThat(!invitation.redeemed, 403, 'invitation_used');
    requireThat(invitation.expires_at > now, 403, 'invitation_unavailable');
    const clinic = this.db.prepare('SELECT * FROM clinics WHERE id=?').get(invitation.clinic_id);
    requireThat(clinic && !clinic.revoked && clinic.paid_through > now, 403, 'sponsorship_inactive');
    const result = { clinicName: clinic.name, endpointHost: new URL(clinic.endpoint).host, expiresAtMilliseconds: invitation.expires_at };
    const policy = this.signPolicy(clinic);
    if (policy) result.policy = policy;
    if (invitation.request_json) result.request = JSON.parse(invitation.request_json);
    return result;
  }

  /** V2: proof is generated and durably stored by the phone before its first request.
   * Same invitation + installation + secret recovers the same membership for 24 hours.
   * No plaintext refresh/recovery secret or replay response is stored by the server.
   */
  redeem({ invitationCode, installationID, enrollmentSecret, expectedPolicyVersion }) {
    requireThat(id(installationID) && typeof invitationCode === 'string' &&
      /^[A-Za-z0-9_-]{32,128}$/.test(invitationCode) && typeof enrollmentSecret === 'string' &&
      /^[A-Za-z0-9_-]{43}$/.test(enrollmentSecret));
    // Optional so phones built before previews still redeem. When present, it is the policyVersion
    // of the policy the patient reviewed; any other current version refuses before anything is created.
    requireThat(expectedPolicyVersion === undefined || (Number.isSafeInteger(expectedPolicyVersion) && expectedPolicyVersion >= 1));
    const now = this.now(), invitationHash = hash(invitationCode), secretHash = hash(enrollmentSecret);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const invitation = this.db.prepare('SELECT * FROM invitations WHERE token_hash=?').get(invitationHash);
      requireThat(invitation && (invitation.redeemed || invitation.expires_at > now), 403, 'invitation_unavailable');
      const clinic = this.db.prepare('SELECT * FROM clinics WHERE id=?').get(invitation.clinic_id);
      requireThat(clinic && !clinic.revoked && clinic.paid_through > now, 403, 'sponsorship_inactive');
      let membership;
      if (invitation.redeemed) {
        membership = this.db.prepare('SELECT * FROM sponsorships WHERE enrollment_invitation_hash=?').get(invitationHash);
        requireThat(membership && !membership.revoked && membership.recovery_until > now &&
          membership.installation_id === installationID && membership.refresh_hash === secretHash,
          403, 'invitation_unavailable');
        this.requirePolicyVersion(clinic, expectedPolicyVersion);
      } else {
        requireThat(invitation.expires_at > now, 403, 'invitation_unavailable');
        this.requirePolicyVersion(clinic, expectedPolicyVersion);
        membership = { id: randomUUID(), installation_id: installationID, request_json: invitation.request_json };
        this.db.prepare(`INSERT INTO sponsorships(id,clinic_id,installation_id,refresh_hash,created_at,
          enrollment_invitation_hash,recovery_until,handle,last_seen_day,request_json) VALUES(?,?,?,?,?,?,?,?,?,?)`)
          .run(membership.id, clinic.id, installationID, secretHash, now, invitationHash, now + DAY,
            invitation.handle ?? newHandle(), startOfDay(now), invitation.request_json);
        this.db.prepare('UPDATE invitations SET redeemed=1,request_json=NULL WHERE token_hash=?').run(invitationHash);
        this.audit('enrollment', clinic.id);
      }
      const result = this.issue(clinic, membership, now);
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** 409 `policy_changed` with the current signed policy (display-only, like a preview) so the phone can ask again. */
  requirePolicyVersion(clinic, expectedPolicyVersion) {
    if (expectedPolicyVersion === undefined || expectedPolicyVersion === clinic.policy_version) return;
    const policy = this.signPolicy(clinic);
    throw new LicensingError(409, 'policy_changed', policy ? { policy } : undefined);
  }

  sponsorship(refreshToken, installationID) {
    requireThat(id(installationID) && typeof refreshToken === 'string' && refreshToken.length <= 128, 401, 'unauthorized');
    const membership = this.db.prepare('SELECT * FROM sponsorships WHERE refresh_hash=? AND installation_id=?')
      .get(hash(refreshToken), installationID);
    requireThat(membership, 401, 'unauthorized');
    return membership;
  }

  refresh({ refreshToken, installationID }) {
    const membership = this.sponsorship(refreshToken, installationID);
    const clinic = this.db.prepare('SELECT * FROM clinics WHERE id=?').get(membership.clinic_id);
    const now = this.now();
    requireThat(!membership.revoked && clinic && !clinic.revoked && clinic.paid_through > now, 403, 'sponsorship_inactive');
    // Day precision only, and never shown to the clinic: it feeds the derived "not checking in" status.
    this.db.prepare('UPDATE sponsorships SET last_seen_day=? WHERE id=?').run(startOfDay(now), membership.id);
    return this.issue(clinic, membership, now);
  }

  /** The phone reports what the patient sends. Only for requests licensing holds; otherwise the phone tells the clinic's server. */
  select({ refreshToken, installationID, selection }) {
    const membership = this.sponsorship(refreshToken, installationID), value = validateSelection(selection);
    requireThat(!membership.revoked, 403, 'sponsorship_inactive');
    requireThat(membership.request_json, 409, 'request_not_held');
    requireThat(value.requestRevision <= JSON.parse(membership.request_json).revision);
    this.db.prepare('UPDATE sponsorships SET selection_json=? WHERE id=?').run(JSON.stringify(value), membership.id);
  }

  /** Changes what one patient (joined, or still invited) is asked for. The phone keeps sending what was approved. */
  setRequest(adminToken, { reference, request }) {
    const clinic = this.clinicAdmin(adminToken), value = validateRequest(request);
    requireThat(typeof reference === 'string' && /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(reference), 404, 'not_found');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let table = 'sponsorships';
      let row = this.db.prepare('SELECT request_json FROM sponsorships WHERE clinic_id=? AND handle=? AND revoked=0').get(clinic.id, reference);
      if (!row) {
        table = 'invitations';
        row = this.db.prepare('SELECT request_json FROM invitations WHERE clinic_id=? AND handle=? AND redeemed=0 AND expires_at>?').get(clinic.id, reference, this.now());
      }
      requireThat(row, 404, 'not_found');
      const before = row.request_json ? JSON.parse(row.request_json) : null;
      // Once the clinic runs its own patient API, only requests licensing already holds are edited here.
      requireThat(before || !JSON.parse(clinic.policy_json ?? '{}').api, 409, 'request_on_clinic_server');
      const same = before && JSON.stringify(value) === JSON.stringify({ types: before.types, sendAt: before.sendAt });
      const next = same ? before : { revision: (before?.revision ?? 0) + 1, ...value };
      if (!same) this.db.prepare(`UPDATE ${table} SET request_json=? WHERE clinic_id=? AND handle=?`).run(JSON.stringify(next), clinic.id, reference);
      this.db.exec('COMMIT');
      return { changed: !same, request: next };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  disconnect({ refreshToken, installationID }) {
    const membership = this.sponsorship(refreshToken, installationID);
    this.db.prepare("UPDATE sponsorships SET revoked=1,request_json=NULL,selection_json=NULL,revoked_at=?,revoked_by='patient' WHERE id=? AND revoked=0").run(this.now(),membership.id);
  }

  revoke(adminToken, sponsorshipID) {
    const clinic = this.clinicAdmin(adminToken);
    requireThat(typeof sponsorshipID === 'string' && sponsorshipID.length <= 128, 404, 'not_found');
    // Repeating a removal (or removing someone who already left) keeps the first end time, so the
    // 30-day deletion clock in maintain() is never pushed back.
    const result = this.db.prepare("UPDATE sponsorships SET revoked=1,request_json=NULL,selection_json=NULL,revoked_at=COALESCE(revoked_at,?),revoked_by=COALESCE(revoked_by,'clinic') WHERE id=? AND clinic_id=? AND revoked=0").run(this.now(),sponsorshipID, clinic.id);
    if (result.changes === 0) requireThat(this.db.prepare('SELECT 1 FROM sponsorships WHERE id=? AND clinic_id=?').get(sponsorshipID, clinic.id), 404, 'not_found');
  }

  activate(clinicID, paidThroughMilliseconds) {
    requireThat(millis(paidThroughMilliseconds) && paidThroughMilliseconds > this.now());
    const result = this.db.prepare('UPDATE clinics SET paid_through=?,revoked=0 WHERE id=?').run(paidThroughMilliseconds, clinicID);
    requireThat(result.changes === 1, 404, 'not_found');
  }

  audit(action, clinicID) {
    this.db.prepare('INSERT INTO audit(action,clinic_id,at) VALUES(?,?,?)').run(action,clinicID,this.now());
  }

  suspendClinic(clinicID) {
    requireThat(this.db.prepare('UPDATE clinics SET revoked=1 WHERE id=?').run(clinicID).changes === 1,404,'not_found');
    this.audit('suspend',clinicID);
  }

  rotateAdmin(clinicID) {
    const adminToken = secret();
    requireThat(this.db.prepare('UPDATE clinics SET admin_hash=? WHERE id=?').run(hash(adminToken),clinicID).changes === 1,404,'not_found');
    this.audit('rotate_admin',clinicID);
    return { adminToken };
  }

  memberships(adminToken, after = '') {
    const clinic = this.clinicAdmin(adminToken);
    requireThat(typeof after === 'string' && after.length <= 128);
    const rows = this.db.prepare('SELECT id,created_at,revoked,revoked_at,revoked_by,handle,last_seen_day,request_json,selection_json FROM sponsorships WHERE clinic_id=? AND id>? ORDER BY id LIMIT 100')
      .all(clinic.id,after);
    const today = startOfDay(this.now());
    // The clinic sees a derived status only, never when a phone checked in.
    const status = x => x.revoked ? (x.revoked_by === 'clinic' ? 'removed' : 'left')
      : (x.last_seen_day ?? startOfDay(x.created_at)) < today - 3 * DAY ? 'not_checking_in' : 'connected';
    return { memberships: rows.map(x=>({sponsorshipID:x.id,createdAtMilliseconds:x.created_at,revoked:!!x.revoked,
      handle:x.handle ?? null,status:status(x),endedAtMilliseconds:x.revoked_at == null ? null : startOfDay(x.revoked_at),
      request:x.request_json ? JSON.parse(x.request_json) : null,selection:x.selection_json ? JSON.parse(x.selection_json) : null})),
      nextCursor: rows.length === 100 ? rows.at(-1).id : null };
  }

  /** Clinic admin summary for the Connected patients and Connection setup pages. */
  clinicSummary(adminToken) {
    const clinic = this.clinicAdmin(adminToken);
    const active = this.db.prepare('SELECT COUNT(*) AS n FROM sponsorships WHERE clinic_id=? AND revoked=0').get(clinic.id).n;
    return { clinicID: clinic.id, clinicName: clinic.name, endpoint: clinic.endpoint, paidThroughMilliseconds: clinic.paid_through,
      policyVersion: clinic.policy_version, policy: clinic.policy_json ? JSON.parse(clinic.policy_json) : null,
      usualRequest: clinic.usual_request_json ? JSON.parse(clinic.usual_request_json) : null, recordURL: clinic.record_url,
      connectedCount: active };
  }

  /** Saves the Connection setup page. Only a changed policy raises the version and asks connected patients again;
   * the usual request is a starting point for new invitations and never touches anyone already invited. */
  setup(adminToken, { policy, usualRequest, recordURL }) {
    const clinic = this.clinicAdmin(adminToken), value = validatePolicy(policy, { loopbackAPI: this.loopbackAPI });
    const usual = validateRequest(usualRequest), record = validateRecordURL(recordURL);
    const json = JSON.stringify(value), policyChanged = json !== clinic.policy_json, usualJSON = JSON.stringify(usual);
    const changed = policyChanged || usualJSON !== clinic.usual_request_json || record !== clinic.record_url;
    if (changed) {
      this.db.prepare('UPDATE clinics SET policy_json=?,policy_version=policy_version+?,usual_request_json=?,record_url=? WHERE id=?')
        .run(json, policyChanged ? 1 : 0, usualJSON, record, clinic.id);
      if (policyChanged) this.audit('policy', clinic.id);
    }
    return { policyVersion: clinic.policy_version + (policyChanged ? 1 : 0), policy: value, usualRequest: usual, recordURL: record, changed, policyChanged };
  }

  /** The one outside origin a clinic's own pages may talk to (its patient API), or null. Undefined for an unknown clinic. */
  clinicConnectOrigin(clinicID) {
    const clinic = this.db.prepare('SELECT policy_json FROM clinics WHERE id=? AND revoked=0').get(clinicID);
    if (!clinic) return undefined;
    const api = clinic.policy_json && JSON.parse(clinic.policy_json).api;
    return api ? new URL(api).origin : null;
  }

  /** Invitations from the last seven days that were not redeemed: waiting or expired. */
  invitations(adminToken) {
    const clinic = this.clinicAdmin(adminToken), now = this.now();
    const rows = this.db.prepare('SELECT handle,created_at,expires_at,request_json FROM invitations WHERE clinic_id=? AND redeemed=0 AND COALESCE(created_at,expires_at-?)>? ORDER BY expires_at DESC LIMIT 100')
      .all(clinic.id, DAY, now - 7 * DAY);
    return { invitations: rows.map(x => ({ handle: x.handle ?? null, createdAtMilliseconds: x.created_at ?? null,
      expiresAtMilliseconds: x.expires_at, status: x.expires_at > now ? 'waiting' : 'expired',
      request: x.request_json ? JSON.parse(x.request_json) : null })) };
  }

  signPolicy(clinic) {
    if (!clinic.policy_json) return null;
    const claims = { issuer: this.issuer, audience: 'healthmd-clinic-policy', clinicID: clinic.id,
      destinationID: clinic.destination_id, policyVersion: clinic.policy_version, ...JSON.parse(clinic.policy_json) };
    const message = `p2.${this.keyID}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
    const signature = sign('sha256', Buffer.from(message), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${message}.${signature}`;
  }

  eraseClinic(clinicID) {
    // Explicit control-plane deletion; signed offline grants still expire on their original deadline.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM invitations WHERE clinic_id=?').run(clinicID);
      this.db.prepare('DELETE FROM sponsorships WHERE clinic_id=?').run(clinicID);
      this.db.prepare('DELETE FROM audit WHERE clinic_id=?').run(clinicID);
      requireThat(this.db.prepare('DELETE FROM clinics WHERE id=?').run(clinicID).changes === 1,404,'not_found');
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }

  maintain() {
    const now=this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE sponsorships SET enrollment_invitation_hash=NULL,recovery_until=NULL WHERE recovery_until<=?').run(now);
      // Expired invitations stay 7 days so the clinic can see them in its list, then go.
      this.db.prepare(`DELETE FROM invitations WHERE expires_at<=? AND NOT EXISTS
        (SELECT 1 FROM sponsorships WHERE enrollment_invitation_hash=invitations.token_hash AND recovery_until>?)`).run(now-7*DAY,now);
      this.db.prepare('DELETE FROM sponsorships WHERE (revoked=1 AND COALESCE(revoked_at,created_at)<?) OR clinic_id IN (SELECT id FROM clinics WHERE paid_through<?)')
        .run(now-30*DAY,now-90*DAY);
      this.db.prepare('DELETE FROM audit WHERE at<?').run(now-30*DAY);
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }

  issue(clinic, membership, now) {
    // Phones can lag NTP by seconds. Backdate issuance, without relaxing native
    // verification or increasing the maximum signed lifetime or paid-through.
    const issuedAt = Math.max(0, now - 60_000);
    const claims = {
      issuer: this.issuer, audience: this.audience, installationID: membership.installation_id,
      sponsorshipID: membership.id, clinicID: clinic.id, destinationID: clinic.destination_id,
      policyVersion: clinic.policy_version, endpoint: clinic.endpoint,
      issuedAtMilliseconds: issuedAt, expiresAtMilliseconds: Math.min(issuedAt + 7 * DAY, clinic.paid_through),
    };
    const message = `v1.${this.keyID}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
    const signature = sign('sha256', Buffer.from(message), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const result = { grant: `${message}.${signature}`, clinicName: clinic.name, sponsorshipID: membership.id };
    const policy = this.signPolicy(clinic);
    if (policy) result.policy = policy;
    if (membership.request_json) result.request = JSON.parse(membership.request_json);
    return result;
  }
}
