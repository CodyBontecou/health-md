import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  migrateAgentDataSqlite, verifyAgentDataSqliteSchema,
} from '../dist/desktop/internal/agent-data-sqlite-schema.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const generated = '00112233445546778899aabbccddeeff';
const identity = { newStoreId: () => generated, sha256 };
const noIdentityChange = {
  newStoreId: () => { throw Error('unexpected generation'); },
  sha256: () => { throw Error('unexpected revision derivation'); },
};
const fixture = readFileSync(new URL('./fixtures/agent-data-sqlite-schema-native-v1.json', import.meta.url));
assert.equal(sha256(fixture), 'd3d0e4e37a336f1963457c56a20e1c5c4bf3eee0941994c677cfb7f41d5fee5a');
const { cases } = JSON.parse(fixture);
const tables = ['artifacts', 'artifact_schemas', 'artifact_detail_levels', 'records', 'artifact_sources',
  'supersessions', 'imports', 'ingested_partitions', 'unrelated'];

function snapshot(db, normalizeGenerated = false) {
  const schema = db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")
    .all().map(Object.values);
  const names = new Set(schema.filter(row => row[0] === 'table').map(row => row[1]));
  const metadata = {};
  if (names.has('store_meta') && db.prepare('PRAGMA table_info(store_meta)').all().some(row => row.name === 'value')) {
    const rows = db.prepare('SELECT key,typeof(value) AS kind,lower(hex(CAST(value AS BLOB))) AS bytes FROM store_meta ORDER BY key').all();
    for (const { key, kind, bytes } of rows) metadata[key] = [kind, bytes];
  }
  if (normalizeGenerated && metadata.store_id) {
    assert.deepEqual(metadata.store_id, ['text', Buffer.from(generated).toString('hex')]);
    metadata.store_id = ['text', '$generated'];
    const digest = Buffer.from(sha256('healthmd.agent-data.sqlite.revision.v1\n' + generated)).toString('hex');
    if (metadata.content_revision?.[1] === digest) metadata.content_revision = ['text', '$derived'];
  }
  const rows = {};
  for (const table of tables) {
    if (!names.has(table)) continue;
    const sql = 'SELECT * FROM ' + table + (table === 'imports' ? " WHERE source_directory='synthetic-history'" : '');
    rows[table] = db.prepare(sql).all()
      .map(row => Object.values(row).map(value => value instanceof Uint8Array ? { blob: Buffer.from(value).toString('hex') } : value))
      .sort((a, b) => Buffer.compare(Buffer.from(JSON.stringify(a)), Buffer.from(JSON.stringify(b))));
  }
  return { applicationId: db.prepare('PRAGMA application_id').get().application_id,
    version: db.prepare('PRAGMA user_version').get().user_version,
    encoding: db.prepare('PRAGMA encoding').get().encoding, metadata, schema, rows };
}

for (const row of cases) {
  test(`SQLite schema matches the frozen Rust capture for ${row.name}`, () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    try {
      db.exec(row.setup);
      assert.deepEqual(snapshot(db), row.before);
      if (row.nativeReadMessage === null) assert.doesNotThrow(() => verifyAgentDataSqliteSchema(db));
      else assert.throws(() => verifyAgentDataSqliteSchema(db), { message: row.nativeReadMessage });
      assert.deepEqual(snapshot(db), row.before);
      if (row.nativeMigrationMessage === null) {
        migrateAgentDataSqlite(db, identity);
        assert.deepEqual(snapshot(db, row.generated), row.after);
        migrateAgentDataSqlite(db, noIdentityChange);
      } else {
        assert.throws(() => migrateAgentDataSqlite(db, identity), { message: row.nativeMigrationMessage });
      }
      assert.deepEqual(snapshot(db, row.generated), row.after);
    } finally {
      db.close();
    }
  });
}

test('failed BEGIN preserves the enclosing transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('BEGIN; CREATE TABLE caller_owned (value TEXT); INSERT INTO caller_owned VALUES (\'retained\');');
    assert.throws(() => migrateAgentDataSqlite(db, identity), {
      message: 'the Agent Data database could not be initialized',
    });
    assert.equal(db.prepare('SELECT value FROM caller_owned').get().value, 'retained');
    db.exec('ROLLBACK');
    assert.throws(() => db.prepare('SELECT value FROM caller_owned'), /no such table/u);
  } finally {
    db.close();
  }
});

test('SQLite marker driver failures keep the exact read and write diagnostics', () => {
  const db = { prepare() { throw Error('private database detail'); }, exec() { assert.fail('must not write'); } };
  assert.throws(() => verifyAgentDataSqliteSchema(db), { message: 'the Agent Data database could not be read' });
  assert.throws(() => migrateAgentDataSqlite(db, identity), { message: 'the file is not a usable SQLite database' });
});

test('failed entropy or digest writes leave a fresh database uninitialized', () => {
  for (const unavailable of [
    { newStoreId: () => 'bad', sha256 },
    { newStoreId: () => generated, sha256: () => 'bad' },
  ]) {
    const db = new DatabaseSync(':memory:');
    try {
      const before = snapshot(db);
      assert.throws(() => migrateAgentDataSqlite(db, unavailable), {
        message: 'the Agent Data database could not be initialized',
      });
      assert.deepEqual(snapshot(db), before);
      migrateAgentDataSqlite(db, identity);
      assert.equal(snapshot(db).version, 2);
    } finally {
      db.close();
    }
  }
});
