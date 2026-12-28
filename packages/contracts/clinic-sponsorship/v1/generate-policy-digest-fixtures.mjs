// Deterministic consent-digest fixtures for the revision-2 policy content (no keys involved).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

export function canonicalPolicyContent({ data, patientMayChange, refreshRequests, sendAt }) {
  // Keys in sorted order, data ids sorted by code point, no whitespace.
  return JSON.stringify({ data: [...data].sort(), patientMayChange, refreshRequests, sendAt });
}
const digest = policy => createHash('sha256').update(Buffer.from(canonicalPolicyContent(policy), 'utf8')).digest('hex');
const base = { data: ['sleep', 'heart_rate', 'steps'], sendAt: '07:00', patientMayChange: true, refreshRequests: true, locale: 'pt-BR' };
const inputs = [
  ['base', base],
  ['same-content-other-order', { ...base, data: ['steps', 'sleep', 'heart_rate'] }],
  ['locale-and-return-link-ignored', { ...base, locale: 'en', returnURL: 'https://portal.clinic.example/patients' }],
  ['added-type', { ...base, data: [...base.data, 'workouts'] }],
  ['other-time', { ...base, sendAt: '08:30' }],
  ['locked', { ...base, patientMayChange: false }],
  ['no-refresh-requests', { ...base, refreshRequests: false }],
  ['all-types', { ...base, data: ['body_mass', 'heart_rate', 'heart_rate_variability', 'sleep', 'steps', 'workouts'] }],
];
writeFileSync(new URL('./policy-digest-fixtures.json', import.meta.url), JSON.stringify({
  schema: 'healthmd.clinic_policy_consent_digest.fixtures', version: 1,
  algorithm: 'sha256-hex(utf8(canonical_json))',
  cases: inputs.map(([id, policy]) => ({ id, policy, canonical: canonicalPolicyContent(policy), digest: digest(policy) })),
}, null, 2) + '\n');
