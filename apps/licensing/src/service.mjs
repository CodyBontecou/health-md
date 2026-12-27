import { createHash, createPrivateKey, randomBytes, randomUUID, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const hash = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(value);
const millis = value => Number.isSafeInteger(value) && value >= 0;
export const DEFAULT_INVITATION_BASE_URL = 'https://healthmd.app/c/';
export const POLICY_DATA = ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts', 'body_mass'];
export const POLICY_LOCALES = ['en', 'pt-BR'];
const HANDLE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
/** Start of the UTC day: the finest time licensing keeps about when a phone checked in. */
const startOfDay = ms => ms - (ms % DAY);
/** A random 8-character reference the clinic records in its own system; never a name. */
function newHandle() {
  const bytes = randomBytes(8);
  const chars = [...bytes].map(b => HANDLE_ALPHABET[b % HANDLE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
/** Exactly the policy fields a clinic admin may set. Unknown or malformed values are rejected. */
export function validatePolicy(policy) {
  requireThat(policy && typeof policy === 'object' && !Array.isArray(policy));
  const keys = Object.keys(policy).filter(x => x !== 'returnURL').sort().join(',');
  requireThat(keys === 'data,locale,patientMayChange,refreshRequests,sendAt');
  const { data, sendAt, patientMayChange, refreshRequests, locale, returnURL } = policy;
  requireThat(Array.isArray(data) && data.length >= 1 && data.length <= POLICY_DATA.length &&
    new Set(data).size === data.length && data.every(x => POLICY_DATA.includes(x)));
  requireThat(typeof sendAt === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(sendAt));
  requireThat(typeof patientMayChange === 'boolean' && typeof refreshRequests === 'boolean');
  requireThat(POLICY_LOCALES.includes(locale));
  const value = { data: POLICY_DATA.filter(x => data.includes(x)), sendAt, patientMayChange, refreshRequests, locale };
  // Optional "Back to <clinic>" link: same https rules as endpoints, at most 512 characters.
  if (returnURL !== undefined && returnURL !== null && returnURL !== '') {
    const canonical = typeof returnURL === 'string' && returnURL.length <= 512 ? canonicalEndpoint(returnURL) : null;
    requireThat(canonical);
    value.returnURL = canonical;
  }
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

/** Rollback aid for the revision-2 deploy. With licensing stopped, turns a schema-2 database back
 * into the exact schema-1 layout the previous image accepts, keeping every clinic, invitation and
 * membership with its credentials. It drops only revision-2 data: policies (policy_version stays,
 * so phones re-consent after a later re-upgrade), handles, invitation creation times, last-seen
 * days and who ended a membership. Refuses any other schema version.
 */
export function downgradeSchemaToV1(databasePath) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=OFF;');
    requireThat(db.prepare('PRAGMA user_version').get().user_version === 2, 500, 'unsupported_database_version');
    db.exec(`BEGIN IMMEDIATE;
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
    invitationBaseURL = DEFAULT_INVITATION_BASE_URL }) {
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
      requireThat(version <= 2, 500, 'unsupported_database_version');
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

  createInvitation(adminToken) {
    const clinic = this.clinicAdmin(adminToken), now = this.now();
    requireThat(clinic.paid_through > now, 403, 'sponsorship_inactive');
    // Revision 2: nobody joins a clinic before it has chosen what is sent.
    requireThat(clinic.policy_json, 409, 'policy_required');
    const invitationCode = secret(), expiresAtMilliseconds = Math.min(now + DAY, clinic.paid_through), handle = newHandle();
    this.db.prepare('INSERT INTO invitations(token_hash,clinic_id,expires_at,handle,created_at) VALUES(?,?,?,?,?)')
      .run(hash(invitationCode), clinic.id, expiresAtMilliseconds, handle, now);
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
    // Optional so phones built before revision 2 still redeem. When present, it is the policyVersion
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
        membership = { id: randomUUID(), installation_id: installationID };
        this.db.prepare(`INSERT INTO sponsorships(id,clinic_id,installation_id,refresh_hash,created_at,
          enrollment_invitation_hash,recovery_until,handle,last_seen_day) VALUES(?,?,?,?,?,?,?,?,?)`)
          .run(membership.id, clinic.id, installationID, secretHash, now, invitationHash, now + DAY,
            invitation.handle ?? newHandle(), startOfDay(now));
        this.db.prepare('UPDATE invitations SET redeemed=1 WHERE token_hash=?').run(invitationHash);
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

  disconnect({ refreshToken, installationID }) {
    const membership = this.sponsorship(refreshToken, installationID);
    this.db.prepare("UPDATE sponsorships SET revoked=1,revoked_at=?,revoked_by='patient' WHERE id=? AND revoked=0").run(this.now(),membership.id);
  }

  revoke(adminToken, sponsorshipID) {
    const clinic = this.clinicAdmin(adminToken);
    requireThat(typeof sponsorshipID === 'string' && sponsorshipID.length <= 128, 404, 'not_found');
    // Repeating a removal (or removing someone who already left) keeps the first end time, so the
    // 30-day deletion clock in maintain() is never pushed back.
    const result = this.db.prepare("UPDATE sponsorships SET revoked=1,revoked_at=COALESCE(revoked_at,?),revoked_by=COALESCE(revoked_by,'clinic') WHERE id=? AND clinic_id=? AND revoked=0").run(this.now(),sponsorshipID, clinic.id);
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
    const rows = this.db.prepare('SELECT id,created_at,revoked,revoked_at,revoked_by,handle,last_seen_day FROM sponsorships WHERE clinic_id=? AND id>? ORDER BY id LIMIT 100')
      .all(clinic.id,after);
    const today = startOfDay(this.now());
    // The clinic sees a derived status only, never when a phone checked in.
    const status = x => x.revoked ? (x.revoked_by === 'clinic' ? 'removed' : 'left')
      : (x.last_seen_day ?? startOfDay(x.created_at)) < today - 3 * DAY ? 'not_checking_in' : 'connected';
    return { memberships: rows.map(x=>({sponsorshipID:x.id,createdAtMilliseconds:x.created_at,revoked:!!x.revoked,
      handle:x.handle ?? null,status:status(x),endedAtMilliseconds:x.revoked_at == null ? null : startOfDay(x.revoked_at)})),
      nextCursor: rows.length === 100 ? rows.at(-1).id : null };
  }

  /** Clinic admin summary for the Connected patients and Connection setup pages. */
  clinicSummary(adminToken) {
    const clinic = this.clinicAdmin(adminToken);
    const active = this.db.prepare('SELECT COUNT(*) AS n FROM sponsorships WHERE clinic_id=? AND revoked=0').get(clinic.id).n;
    return { clinicName: clinic.name, endpoint: clinic.endpoint, paidThroughMilliseconds: clinic.paid_through,
      policyVersion: clinic.policy_version, policy: clinic.policy_json ? JSON.parse(clinic.policy_json) : null,
      connectedCount: active };
  }

  /** Replaces the policy. Any change increments the version, so every patient agrees again (v1 consent binding). */
  setPolicy(adminToken, policy) {
    const clinic = this.clinicAdmin(adminToken), value = validatePolicy(policy);
    const json = JSON.stringify(value);
    if (json === clinic.policy_json) return { policyVersion: clinic.policy_version, policy: value, changed: false };
    this.db.prepare('UPDATE clinics SET policy_json=?,policy_version=policy_version+1 WHERE id=?').run(json, clinic.id);
    this.audit('policy', clinic.id);
    return { policyVersion: clinic.policy_version + 1, policy: value, changed: true };
  }

  /** Invitations from the last seven days that were not redeemed: waiting or expired. */
  invitations(adminToken) {
    const clinic = this.clinicAdmin(adminToken), now = this.now();
    const rows = this.db.prepare('SELECT handle,created_at,expires_at FROM invitations WHERE clinic_id=? AND redeemed=0 AND COALESCE(created_at,expires_at-?)>? ORDER BY expires_at DESC LIMIT 100')
      .all(clinic.id, DAY, now - 7 * DAY);
    return { invitations: rows.map(x => ({ handle: x.handle ?? null, createdAtMilliseconds: x.created_at ?? null,
      expiresAtMilliseconds: x.expires_at, status: x.expires_at > now ? 'waiting' : 'expired' })) };
  }

  signPolicy(clinic) {
    if (!clinic.policy_json) return null;
    const claims = { issuer: this.issuer, audience: 'healthmd-clinic-policy', clinicID: clinic.id,
      destinationID: clinic.destination_id, policyVersion: clinic.policy_version, ...JSON.parse(clinic.policy_json) };
    const message = `p1.${this.keyID}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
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
    return result;
  }
}
