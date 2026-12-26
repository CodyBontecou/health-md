// Synthetic signatures only. Generates an ephemeral test key and never writes its private part.
import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const root = {
  issuer: 'https://licensing.healthmd.example', audience: 'healthmd-clinic-policy',
  clinicID: 'fictional-clinic', destinationID: 'primary', policyVersion: 2,
  data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts'],
  sendAt: '07:00', patientMayChange: true, refreshRequests: true, locale: 'pt-BR',
};
function token(claims, keyID = 'test-key', version = 'p1') {
  const content = `${version}.${keyID}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${content}.${sign('sha256', Buffer.from(content), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const valid = token(root);
const cases = [{ id: 'valid', token: valid, expected: { ...root } }];
cases.push({ id: 'valid-locked-one-type', token: token({ ...root, data: ['steps'], patientMayChange: false, refreshRequests: false, locale: 'en', sendAt: '23:59' }),
  expected: { ...root, data: ['steps'], patientMayChange: false, refreshRequests: false, locale: 'en', sendAt: '23:59' } });
cases.push({ id: 'valid-return-link', token: token({ ...root, returnURL: 'https://portal.clinic.example/patients' }),
  expected: { ...root, returnURL: 'https://portal.clinic.example/patients' } });
for (const [id, changes] of Object.entries({
  'wrong-issuer': { issuer: 'https://other.example' }, 'grant-audience': { audience: 'healthmd-clinic-access' },
  'other-clinic': { clinicID: 'other' }, 'other-destination': { destinationID: 'other' }, 'other-version': { policyVersion: 3 },
  'empty-data': { data: [] }, 'unknown-data': { data: ['blood_glucose'] }, 'duplicate-data': { data: ['steps', 'steps'] },
  'too-much-data': { data: ['sleep', 'heart_rate', 'heart_rate_variability', 'steps', 'workouts', 'body_mass', 'sleep'] },
  'bad-time': { sendAt: '7:00' }, 'late-time': { sendAt: '24:00' }, 'string-flag': { patientMayChange: 'true' },
  'unknown-locale': { locale: 'fr' }, 'unknown-field': { unexpected: true },
  'http-return-link': { returnURL: 'http://portal.clinic.example/' }, 'userinfo-return-link': { returnURL: 'https://user@portal.clinic.example/' },
  'query-return-link': { returnURL: 'https://portal.clinic.example/?next=x' }, 'number-return-link': { returnURL: 7 },
  'long-return-link': { returnURL: 'https://portal.clinic.example/' + 'a'.repeat(500) },
})) cases.push({ id, token: token({ ...root, ...changes }), expected: null });
const { locale, ...missingLocale } = root;
cases.push({ id: 'missing-field', token: token(missingLocale), expected: null });
cases.push({ id: 'grant-envelope', token: token(root, 'test-key', 'v1'), expected: null });
cases.push({ id: 'unknown-key', token: token(root, 'unknown'), expected: null });
cases.push({ id: 'tampered-payload', token: valid.replace(valid.split('.')[2], Buffer.from(JSON.stringify({ ...root, data: ['steps'] })).toString('base64url')), expected: null });
cases.push({ id: 'oversized', token: 'x'.repeat(8193), expected: null });
writeFileSync(new URL('./policy-fixtures.json', import.meta.url), JSON.stringify({
  schema: 'healthmd.clinic_policy_verification.fixtures', version: 1,
  issuer: root.issuer, audience: root.audience, key_id: 'test-key',
  grant: { clinicID: root.clinicID, destinationID: root.destinationID, policyVersion: root.policyVersion },
  public_key_der: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), cases,
}, null, 2) + '\n');
