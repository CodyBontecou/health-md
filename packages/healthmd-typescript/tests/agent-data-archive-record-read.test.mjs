import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const dist = process.env.HEALTHMD_ARCHIVE_RECORD_TEST_DIST;
const moduleURL = name => dist ? pathToFileURL(`${dist}/${name}`) : new URL(`../dist/${name}`, import.meta.url);
const { openAgentDataRecordReadConformance } = await import(moduleURL('desktop/agent-data-catalog-conformance.js'));
const fixtures = new URL('../../../apps/cli/tests/typescript-host/agent-data/fixtures/', import.meta.url);
function read(name, expectedHash) {
  const bytes = readFileSync(new URL(name, fixtures));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedHash);
  return bytes;
}
const corpus = JSON.parse(read('record-read-archive-rust-v1.json',
  'cb40e46113e01a2f298b86da55acabedd9900f192eada1e2f764dbb8d4b64a6e'));
const raw = JSON.parse(read('record-read-raw-v1.json',
  'ca815a9efad230141e2527cd900e70666d4390d04541ee1bf4f4c1862c36b362'));
const payload = read('records-expansion-payloads/dbe7e7aa8c5b3a3f4909f4cbfc4640c5d0e2f3757a44ab4487877badf4b64879',
  'dbe7e7aa8c5b3a3f4909f4cbfc4640c5d0e2f3757a44ab4487877badf4b64879');
const cargo = readFileSync(new URL('../../../apps/cli/Cargo.toml', import.meta.url), 'utf8');
const productVersion = cargo.split('[workspace.package]')[1]?.split(/\n\[/)[0]?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
assert.ok(productVersion, 'Owning product version is source, not an expected output field');
assert.deepEqual(corpus.cases.map(row => row.case_id), ['archive-record-full', 'archive-record-denied', 'record-absent-full']);
const rows = table => table.rows.map(row => Object.fromEntries(table.columns.map((key, index) => [key, row[index]])));

function source(grantJson) {
  const live = new Map();
  const calls = { grant: 0, snapshot: 0, payload: 0, bytes: 0 };
  return {
    calls,
    port: {
      async loadGrant() { calls.grant += 1; return { status: 'success', grantJson }; },
      async loadRecordsSnapshot() {
        calls.snapshot += 1;
        live.clear();
        // All original scopes and artifact descriptors; never prefiltered expected records.
        return {
          status: 'success', schema: 'healthmd.native_agent_data_records_snapshot', schemaVersion: 1,
          backing: 'database', indexRevision: raw.tables.store_meta.rows.find(row => row[0] === 'content_revision')[1],
          records: rows(raw.tables.records).map(row => ({
            metricIdsJson: row.metric_ids, sourceId: row.source_id, detailLevel: row.detail_level,
            ownerDate: row.owner_date, startTime: row.start_time, endTime: row.end_time,
            recordId: row.record_id, artifactId: row.artifact_id, locatorType: row.locator_type,
            locatorValue: row.locator_value, sourceSchema: row.source_schema,
            sourceSchemaVersion: row.source_schema_version === null ? null : String(row.source_schema_version),
            captureStatus: row.capture_status,
          })),
          artifacts: rows(raw.tables.artifacts).map(row => {
            const capability = Object.freeze({});
            live.set(capability, row);
            return { artifactId: row.artifact_id, byteCount: String(row.byte_count), capability };
          }),
        };
      },
      async readVerifiedArtifact(capability) {
        calls.payload += 1;
        const descriptor = live.get(capability);
        assert.ok(descriptor, 'Only a current snapshot-owned capability may read');
        assert.equal(descriptor.artifact_id, createHash('sha256').update(payload).digest('hex'));
        assert.equal(String(payload.length), String(descriptor.byte_count));
        calls.bytes += payload.length;
        return { status: 'success', bytes: new Uint8Array(payload) };
      },
    },
  };
}
function standardHash() {
  const live = new Map();
  const calls = { create: 0, update: 0, finish: 0, discard: 0, bytes: 0 };
  return {
    live, calls,
    port: {
      async create() {
        calls.create += 1;
        const handle = Object.freeze({});
        live.set(handle, createHash('sha256'));
        return handle;
      },
      async update(handle, bytes) {
        const slot = live.get(handle);
        assert.ok(slot);
        assert.ok(bytes instanceof Uint8Array && bytes.length <= 65536);
        calls.update += 1;
        calls.bytes += bytes.length;
        slot.update(Buffer.from(bytes));
      },
      async finish(handle) {
        const slot = live.get(handle);
        assert.ok(slot);
        calls.finish += 1;
        live.delete(handle);
        return slot.digest('hex');
      },
      async discard(handle) {
        calls.discard += 1;
        assert.ok(live.delete(handle));
      },
    },
  };
}

test('existing record-read host reproduces the new actual archive-object and two denial transcripts', async () => {
  // Synthetic Node test ports only; actual held-SQLite/closed-host proof is a separate gate.
  const transcripts = new Map();
  for (const row of corpus.cases) {
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const native = source(row.grant_json_utf8);
      const hash = standardHash();
      const session = await openAgentDataRecordReadConformance(native.port, hash.port, productVersion);
      let stdout = '';
      try {
        for (const line of row.requests_ndjson_utf8.split('\n').filter(Boolean)) {
          const response = await session.handle(Buffer.from(line));
          if (response !== undefined) stdout += Buffer.from(response).toString('utf8') + '\n';
        }
      } finally {
        await session.close?.();
      }
      assert.equal(stdout, row.stdout_utf8, row.case_id + ' whole NDJSON');
      assert.equal(createHash('sha256').update(stdout).digest('hex'), row.stdout_sha256);
      assert.equal(row.stderr_utf8, '');
      assert.equal(row.exit, 0);
      const positive = row.case_id === 'archive-record-full';
      assert.deepEqual(native.calls, { grant: 1, snapshot: 2, payload: positive ? 1 : 0, bytes: positive ? 6704 : 0 });
      assert.equal(hash.calls.create, positive ? 1 : 0);
      assert.equal(hash.calls.finish, positive ? 1 : 0);
      assert.equal(hash.calls.bytes, positive ? 181 : 0);
      assert.equal(hash.calls.discard, 0);
      assert.equal(hash.live.size, 0);
      assert.deepEqual(Object.keys(native.port), ['loadGrant', 'loadRecordsSnapshot', 'readVerifiedArtifact']);
      transcripts.set(row.case_id, stdout);
    }
  }
  assert.equal(transcripts.get('archive-record-denied'), transcripts.get('record-absent-full'));
});
