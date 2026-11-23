import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeAgentDataIngestManifest as decode } from '../dist/operations/agent-data-ingest-manifest.js';
import { projectAgentDataGatewayReceipt as project } from '../dist/desktop/internal/agent-data-gateway-receipt.js';

const digest = 'a'.repeat(64);
const retained = 'b'.repeat(64);
const base = {
  schema: 'healthmd.agent_data_ingest', schema_version: 1, artifact_kind: 'health_data_daily', platform: 'apple',
  artifact_schema: 'healthmd.health_data', artifact_schema_version: 8, owner_date: '2026-03-15',
  physical_format: 'json', media_type: 'application/json', byte_count: 10, sha256: digest,
  completeness: { type: 'complete' },
};
const partial = { type: 'partial', finalized: true, covered_owner_dates: ['2026-03-16','2026-03-15'] };
const parse = (value, surface = 'gateway') => decode(Buffer.from(JSON.stringify(value)), surface, async () => {});

test('v1 validates all artifact families while keeping informational metadata exact', async () => {
  for (const [kind, platform, format, completeness] of [
    ['health_data_daily','apple','json',partial],
    ['external_provider_daily','apple','json',base.completeness],
    ['raw_snapshot','android','ndjson',base.completeness],
    ['raw_changes','android','json',base.completeness],
  ]) {
    const uploaded = { ...base, artifact_kind: kind, platform, physical_format: format, completeness };
    const wire = JSON.stringify(uploaded).replace('"artifact_schema_version":8', '"artifact_schema_version":18446744073709551615');
    const actual = await decode(Buffer.from(wire), 'gateway', async () => {});
    assert.equal(actual.status, 'valid');
    assert.deepEqual(actual.manifest, {
      kind, platform, schema: base.artifact_schema, schemaVersion: 18446744073709551615n,
      ownerDate: base.owner_date, physicalFormat: format, mediaType: base.media_type, byteCount: 10,
      sha256: digest, recordCount: null, completeness,
    });
  }
  assert.equal((await parse({ ...base, artifact_schema: '😀'.repeat(128), record_count: null })).status, 'valid');
  const repeated = JSON.stringify(base).replace('"byte_count":10', '"byte_count":0,"byte_count":10');
  assert.equal((await decode(Buffer.from(repeated), 'gateway', async () => {})).status, 'valid');
});

test('v1 preserves validation bounds and gateway nonfinalization precedence', async () => {
  for (const invalid of [
    { owner_date: '2026-02-29' }, { artifact_schema: '😀'.repeat(129) }, { media_type: '' },
    { artifact_schema_version: 0 }, { byte_count: 67_108_865 }, { sha256: 'A'.repeat(64) },
    { record_count: 0 }, { source: 'unexpected' }, { platform: 'ios' },
    { artifact_kind: 'raw_snapshot', completeness: partial },
    { completeness: { ...partial, covered_owner_dates: ['2026-03-15','2026-03-15'] } },
    { completeness: { ...partial, extra: 0 } },
  ]) {
    assert.deepEqual(await parse({ ...base, ...invalid }), { status: 'rejected', code: 'manifest_incomplete' });
  }
  const unfinalized = { unsupported: 1, completeness: { type: 'partial', finalized: false } };
  assert.deepEqual(await parse(unfinalized), { status: 'rejected', code: 'transient' });
  assert.deepEqual(await parse(unfinalized, 'local'), { status: 'rejected', code: 'manifest_incomplete' });
  const decimal = JSON.stringify(base).replace('"byte_count":10', '"byte_count":10.0');
  assert.deepEqual(await decode(Buffer.from(decimal), 'gateway', async () => {}), { status:'rejected', code:'manifest_incomplete' });
});

test('acceptance reports the uploaded revision independently from the authoritative revision', async () => {
  const partition = {
    owner_date: base.owner_date, authoritative: { revision_id: retained, completeness: base.completeness },
    complete_revision_present: true, partial_revision_present: true,
  };
  const result = await project({
    surface: 'gateway', role: 'finalized_partial', manifest: Buffer.from(JSON.stringify({ ...base, platform:'android', completeness: partial })),
    artifactByteCount:'10', artifactSha256:digest, partition,
  });
  assert.deepEqual(result.stored, { byte_count: 10, completeness: partial, revision_id: digest });
  assert.deepEqual(result.partition, partition);
  const priorOwner = { ...partition, owner_date: '2026-03-14', partial_revision_present: false };
  const replay = await project({
    surface: 'gateway', role: 'finalized_partial', manifest: Buffer.from(JSON.stringify({ ...base, completeness: partial })),
    artifactByteCount:'10', artifactSha256:digest, partition: priorOwner,
  });
  assert.deepEqual(replay.partition, priorOwner, 'preserve the native fallback partition for identical bytes');
});

test('pre-commit and absent-partition refusals omit partition and stored fields', async () => {
  for (const [manifest, role, artifactByteCount, artifactSha256, code] of [
    ['{', 'manifest_refusal', null, null, 'manifest_incomplete'],
    [JSON.stringify({ completeness: { type: 'partial', finalized: false } }), 'manifest_refusal', null, null, 'transient'],
    [JSON.stringify(base), 'integrity_refusal', '9', null, 'truncated'],
    [JSON.stringify(base), 'integrity_refusal', '10', retained, 'checksum_invalid'],
  ]) {
    assert.deepEqual(await project({ surface: 'gateway', role, manifest: Buffer.from(manifest),
      artifactByteCount, artifactSha256, partition: null }), {
      schema: 'healthmd.agent_ingest_response', schema_version: 1,
      outcome: 'rejected', rejection: { code },
    });
  }
  await assert.rejects(project({ surface: 'gateway', role: 'manifest_refusal', manifest: Buffer.from(JSON.stringify(base)),
    artifactByteCount: null, artifactSha256: null, partition: null }), /invalid manifest refusal/);
  await assert.rejects(project({ surface: 'gateway', role: 'complete', manifest: Buffer.from(JSON.stringify(base)),
    artifactByteCount: '10', artifactSha256: digest, partition: null }), /invalid committed observation/);
});

test('local ingest distinguishes unreadable files from unfinalized manifests', async () => {
  const partition = {
    owner_date: base.owner_date, authoritative: { revision_id: retained, completeness: base.completeness },
    complete_revision_present: true, partial_revision_present: false,
  };
  const facts = { surface: 'local', role: 'artifact_unavailable', manifest: Buffer.from(JSON.stringify(base)),
    artifactByteCount: null, artifactSha256: null, partition };
  assert.deepEqual(await project(facts), {
    schema: 'healthmd.agent_ingest_response', schema_version: 1, outcome: 'rejected',
    partition, rejection: { code: 'transient' },
  });
  await assert.rejects(project({ ...facts, surface: 'gateway' }), /invalid local artifact failure/);
  const unfinalized = Buffer.from(JSON.stringify({ completeness: { type: 'partial', finalized: false } }));
  assert.equal((await project({ ...facts, role: 'manifest_refusal', manifest: unfinalized,
    partition: null })).rejection.code, 'manifest_incomplete');
});
