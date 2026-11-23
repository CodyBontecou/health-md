import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { importAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-import.js';
import { migrateAgentDataSqlite } from '../dist/desktop/internal/agent-data-sqlite-schema.js';

const identity = { newStoreId: () => '00112233445546778899aabbccddeeff',
  sha256: bytes => createHash('sha256').update(bytes).digest('hex') };
const day = value => Buffer.from(JSON.stringify({
  schema: 'healthmd.health_data', schema_version: 8, date: '2026-03-15', activity: { steps: value },
}));
const source = (bytes, relativePath = 'day.json') => ({
  relativePath, format: 'json', read: async () => bytes,
});
const parse = JSON.parse;
function fixture() {
  const db = new DatabaseSync(':memory:');
  migrateAgentDataSqlite(db, identity);
  const clock = () => '2026-03-16T00:00:00+00:00';
  return { db, run: async (...sources) => parse(await importAgentDataSqlite(db, '/synthetic', sources,
    identity, clock, async () => {})),
  count: table => db.prepare('SELECT count(*) AS count FROM ' + table).get().count };
}

test('SQLite writer preserves payloads, duplicate aliases and the revision on re-import', async () => {
  const { db, run, count } = fixture();
  try {
    const payload = day(21);
    const initial = await run(source(payload));
    const duplicate = await run(source(payload, 'alias.json'));
    assert.equal(initial.index_revision, duplicate.index_revision);
    assert.equal(duplicate.duplicate_artifact_count, 1);
    const replacement = await run(source(day(42)));
    const repeat = await run(source(day(42)));
    assert.equal(repeat.supersession_observation_count, 1);
    assert.equal(repeat.index_revision, replacement.index_revision);
    assert.equal(count('artifacts'), 2);
    assert.equal(count('artifact_sources'), 3);
    assert.equal(count('supersessions'), 1);
    const row = db.prepare('SELECT payload FROM artifacts WHERE artifact_id = ?').get(identity.sha256(payload));
    assert.deepEqual(Buffer.from(row.payload), payload);
  } finally {
    db.close();
  }
});

test('changed bytes stop import with no committed artifact and an unfinished audit', async () => {
  const { db, run, count } = fixture();
  try {
    let reads = 0;
    await assert.rejects(run({ ...source(day(21)), read: async () => day(++reads === 1 ? 21 : 42) }),
      { message: 'the export artifact changed during the Agent Data import' });
    assert.equal(count('artifacts'), 0);
    assert.equal(db.prepare('SELECT finished_at FROM imports').get().finished_at, null);
  } finally {
    db.close();
  }
});

test('a failed artifact write rolls back, and a failed association can be retried as a duplicate', async () => {
  const { db, run, count } = fixture();
  try {
    db.exec("CREATE TRIGGER stop_record BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'synthetic'); END;");
    await assert.rejects(run(source(day(21))), { message: 'the Agent Data import could not be completed' });
    assert.equal(count('artifacts'), 0);
    db.exec("DROP TRIGGER stop_record; CREATE TRIGGER stop_source BEFORE INSERT ON artifact_sources BEGIN SELECT RAISE(ABORT, 'synthetic'); END;");
    await assert.rejects(run(source(day(21))), { message: 'the Agent Data import could not be completed' });
    assert.equal(count('artifacts'), 1);
    assert.equal(count('artifact_sources'), 0);
    db.exec('DROP TRIGGER stop_source');
    const retry = await run(source(day(21)));
    assert.equal(retry.duplicate_artifact_count, 1);
    assert.equal(count('artifact_sources'), 1);
    assert.equal(db.prepare('SELECT count(*) AS count FROM imports WHERE finished_at IS NULL').get().count, 2);
  } finally {
    db.close();
  }
});

test('the import audit can be completed above the JavaScript safe integer range', async () => {
  const { db, run } = fixture();
  try {
    db.exec("INSERT INTO sqlite_sequence VALUES ('imports', 9007199254740992)");
    await run(source(day(21)));
    const statement = db.prepare('SELECT import_id, imported_count, finished_at FROM imports');
    statement.setReadBigInts(true);
    const row = statement.get();
    assert.equal(row.import_id, 9007199254740993n);
    assert.equal(row.imported_count, 1n);
    assert.ok(row.finished_at);
  } finally {
    db.close();
  }
});
