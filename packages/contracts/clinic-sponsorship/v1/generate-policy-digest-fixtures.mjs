// Deterministic consent-digest fixtures for the revision-3 policy content (no keys involved).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

export function canonicalPolicyContent({ api = '', refreshRequests }) {
  // Keys in sorted order, no whitespace, "/" not escaped. No clinic server is the empty string.
  return JSON.stringify({ api, refreshRequests });
}
const digest = policy => createHash('sha256').update(Buffer.from(canonicalPolicyContent(policy), 'utf8')).digest('hex');
const base = { refreshRequests: true };
const inputs = [
  ['base', base],
  ['return-link-ignored', { ...base, returnURL: 'https://portal.clinic.example/patients' }],
  ['no-refresh-requests', { refreshRequests: false }],
  ['clinic-server', { ...base, api: 'https://intake.clinic.example/healthmd/' }],
  ['other-clinic-server', { ...base, api: 'https://other.clinic.example/healthmd/' }],
];
// The keys a phone derives from its invitation code: one for the clinic's own server, one for its uploads.
const derive = (label, code) => createHash('sha256').update(`${label}\n${code}`).digest('base64url');
const hash = key => createHash('sha256').update(key).digest('hex');
const codes = ['EXAMPLE_code-0123456789_abcdefghijklmnopqrs', 'x'.repeat(32)];
writeFileSync(new URL('./policy-digest-fixtures.json', import.meta.url), JSON.stringify({
  schema: 'healthmd.clinic_policy_consent_digest.fixtures', version: 2,
  algorithm: 'sha256-hex(utf8(canonical_json))',
  cases: inputs.map(([id, policy]) => ({ id, policy, canonical: canonicalPolicyContent(policy), digest: digest(policy) })),
  request_keys: codes.map(invitationCode => { const key = derive('healthmd-clinic-request-v1', invitationCode);
    return { invitationCode, requestKey: key, requestKeyHash: hash(key) }; }),
  upload_keys: codes.map(invitationCode => { const key = derive('healthmd-clinic-upload-v1', invitationCode);
    return { invitationCode, uploadKey: key, uploadKeyHash: hash(key) }; }),
}, null, 2) + '\n');
