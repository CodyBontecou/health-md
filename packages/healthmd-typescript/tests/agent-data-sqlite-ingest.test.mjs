import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ingestAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-ingest.js';
import { migrateAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-schema.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = { newStoreId: () => '00112233445546778899aabbccddeeff', sha256 };
const frozen = readFileSync(new URL('./fixtures/agent-data-daily-ingest-index-native-v1.json', import.meta.url));
assert.equal(sha256(frozen), 'f734c53f14ba2466a5517c93fd36210e3d0c5d14df96833ed923f7ef78e33ab5');
const row = JSON.parse(frozen).cases[0];
const artifact = Buffer.concat(row.artifact.map(([piece, count]) => {
  const bytes = Buffer.from(piece, 'base64');
  return count === 1 ? bytes : Buffer.alloc(count * bytes.length, bytes);
}));
const manifest = JSON.parse(Buffer.from(row.manifest_base64, 'base64'));
const encode = value => Buffer.from(JSON.stringify(value));
const partial = { type: 'partial', finalized: true, covered_owner_dates: [manifest.owner_date] };

function setup() {
  const db = new DatabaseSync(':memory:');
  let tick = 0;
  const run = (overrides = {}) => ingestAgentDataSqlite(db, {
    surface: 'local', sourceFormat: 'json', readManifest: async () => encode(manifest),
    readArtifact: async () => artifact, ...overrides,
  }, identity, () => `2026-01-01T00:00:${String(++tick).padStart(2, '0')}+00:00`, async () => {});
  const count = table => db.prepare('SELECT count(*) AS count FROM ' + table).get().count;
  const revision = () => db.prepare("SELECT value FROM store_meta WHERE key = 'content_revision'").get().value;
  return { db, run, count, revision };
}

test('partition-write failure rolls back native-equivalent artifact rows and revision in either surface', async () => {
  for (const surface of ['local', 'gateway']) {
    const { db, run, count, revision } = setup();
    try {
      migrateAgentDataSqlite(db, identity);
      const emptyRevision = revision();
      db.exec("CREATE TRIGGER stop BEFORE INSERT ON ingested_partitions BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
      if (surface === 'gateway') assert.equal((await run({ surface })).rejection.code, 'transient');
      else await assert.rejects(run(), { message: 'the Agent Data ingest could not be completed' });
      for (const table of ['artifacts', 'records', 'artifact_schemas', 'artifact_detail_levels', 'ingested_partitions']) {
        assert.equal(count(table), 0);
      }
      assert.equal(revision(), emptyRevision);
      db.exec('DROP TRIGGER stop');
      assert.equal((await run({ surface })).outcome, 'accepted');
      assert.equal(count('artifacts'), 1);
    } finally { db.close(); }
  }
});

test('retries retain the sequence and timestamp, upgrade in place and never demote', async () => {
  const { db, run, revision, count } = setup();
  try {
    const uploadPartial = () => encode({ ...manifest, completeness: partial });
    assert.equal((await run({ readManifest: async () => uploadPartial() })).partition.partial_revision_present, true);
    const first = db.prepare('SELECT ingest_sequence, accepted_at, covered_owner_dates FROM ingested_partitions').get();
    const before = revision();
    assert.equal((await run()).partition.authoritative.completeness.type, 'complete');
    const repeat = await run({ readManifest: async () => uploadPartial() });
    assert.equal(repeat.partition.authoritative.completeness.type, 'complete');
    assert.equal(repeat.partition.partial_revision_present, false);
    assert.equal(count('artifacts'), 1);
    assert.equal(revision(), before);
    assert.deepEqual(db.prepare('SELECT ingest_sequence, accepted_at, covered_owner_dates FROM ingested_partitions').get(), first);
  } finally { db.close(); }
});

test('integrity failures attach the existing partition without changing its SQLite rows', async () => {
  const { db, run, count, revision } = setup();
  try {
    const accepted = await run();
    const before = revision();
    for (const [bytes, code] of [
      [undefined, 'transient'], [artifact.subarray(1), 'truncated'], [Buffer.alloc(artifact.length, 1), 'checksum_invalid'],
    ]) {
      const receipt = await run({ readArtifact: async () => bytes });
      assert.equal(receipt.rejection.code, code);
      assert.deepEqual(receipt.partition, accepted.partition);
    }
    assert.equal(count('ingested_partitions'), 1);
    assert.equal(revision(), before);
  } finally { db.close(); }
});

test('wide SQLite partition sequences survive supersession on the same connection', async () => {
  const { db, run, count } = setup();
  try {
    await run();
    db.exec("UPDATE sqlite_sequence SET seq = 9007199254740992 WHERE name = 'ingested_partitions'");
    const replacement = Buffer.from(artifact.toString() + ' ');
    const receipt = await run({ readArtifact: async () => replacement,
      readManifest: async () => encode({ ...manifest, byte_count: replacement.length, sha256: sha256(replacement) }) });
    assert.equal(receipt.partition.authoritative.revision_id, sha256(replacement));
    assert.equal(count('supersessions'), 1);
    const query = db.prepare('SELECT MAX(ingest_sequence) AS sequence FROM ingested_partitions');
    query.setReadBigInts(true);
    assert.equal(query.get().sequence, 9007199254740993n);
  } finally { db.close(); }
});

test('malformed gateway manifests leave a fresh store uninitialized and read no artifact', async () => {
  const { db, run } = setup();
  try {
    const receipt = await run({ surface: 'gateway', readManifest: async () => encode({
      completeness: { type: 'partial', finalized: false },
    }), readArtifact: async () => assert.fail('artifact must stay unread') });
    assert.equal(receipt.rejection.code, 'transient');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
  } finally { db.close(); }
});

test('stored artifact bytes stay owned through the index parser awaits', async () => {
  const { db, run } = setup();
  try {
    const mutable = Buffer.from(artifact);
    const receipt = await run({ readArtifact: async () => {
      setImmediate(() => mutable.fill(0));
      return mutable;
    } });
    assert.equal(receipt.outcome, 'accepted');
    assert.deepEqual(Buffer.from(db.prepare('SELECT payload FROM artifacts').get().payload), artifact);
  } finally { db.close(); }
});
