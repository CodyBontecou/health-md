import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openAgentDataGrant } from '../../operations/internal/agent-data.js';
import { sameFile, stillBound } from './agent-data-filesystem.mjs';
import { openAgentDataSqliteRead } from './agent-data-sqlite-read.js';
import { serveBoundAgentDataStdio } from './agent-data-stdio.js';
import { boundServePath, openError, privateAgentDataStdioSession, privateServePaths, readServeGrant } from './private-agent-data-serve-cli.mjs';

const invalidDatabase = 'the Agent Data database could not be opened';
const schemaFailures = new Set([
  'the Agent Data database could not be read',
  'the file is not an imported Health.md Agent Data database',
  'the Agent Data database was created by a newer Health.md version',
]);

async function take(paths) {
  const database = await boundServePath(paths.database, 'database');
  const grant = await boundServePath(paths.grant, 'grant');
  if (sameFile(grant.stat, database.stat)) throw openError('the Agent Data grant must be stored outside the Agent Data database');
  const grantJson = await readServeGrant(grant);

  let db;
  try {
    if (!await stillBound(database.bytes, database.stat, false)) throw Error();
    db = new DatabaseSync(database.path, { readOnly: true, allowExtension: false });
    if (!await stillBound(database.bytes, database.stat, false)) throw Error();
    db.exec('PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 5000');
  } catch {
    db?.close();
    await openAgentDataGrant({ loadGrant: async () => ({ status: 'success', grantJson }) });
    throw openError(invalidDatabase);
  }
  try {
    const records = await openAgentDataSqliteRead(db, grantJson, value => createHash('sha256').update(value).digest('hex'));
    return privateAgentDataStdioSession(records, () => db.close());
  } catch (error) {
    db.close();
    if (schemaFailures.has(error?.message)) throw openError(error.message);
    throw error;
  }
}

const paths = privateServePaths(process.argv.slice(2), 'database');
if (process.permission === undefined || paths === undefined) {
  process.stderr.write('Private Agent Data SQLite serve unavailable.\n');
  process.exitCode = 2;
} else {
  const role = 'private_local_agent_data_sqlite_stdio';
  process.exitCode = await serveBoundAgentDataStdio(Object.freeze({ role, take: () => take(paths) }), process);
}
