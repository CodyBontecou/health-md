import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { writeDesktopJson } from '../json.js';
import { resolveImportPaths, sameFile, scanImportSources } from './agent-data-import-filesystem.mjs';
import { importAgentDataSqlite } from './agent-data-sqlite-import.js';

const complete = 'the Agent Data import could not be completed';
const createFailure = 'the Agent Data database could not be created';
const knownFailures = new Set([
  complete, createFailure,
  'the Agent Data database path must be absolute',
  'the Agent Data database path has no parent directory',
  'the Agent Data database directory does not exist',
  'the Agent Data database path has no file name',
  'the Agent Data database must be a non-symlink file',
  'the Agent Data database must be stored outside the import directory',
  'the Agent Data directory must be an absolute path',
  'the Agent Data directory does not exist or is inaccessible',
  'the Agent Data directory must be an existing non-symlink directory',
  'the Agent Data directory could not be resolved',
  'the Agent Data directory exceeds the supported nesting depth',
  'the Agent Data directory could not be scanned',
  'the Agent Data directory changed during indexing',
  'the Agent Data directory contains too many candidate files',
  'an Agent Data artifact path exceeds the supported bound',
  'the file is not a usable SQLite database',
  'the file is not a Health.md Agent Data database',
  'the Agent Data database was created by a newer Health.md version',
  'the Agent Data database could not be initialized',
  'the Agent Data import could not be started',
  'the export artifact changed during the Agent Data import',
]);

function argumentsForImport(argv) {
  if (argv.length !== 7 || argv[0] !== '--json' || argv[1] !== 'data' || argv[2] !== 'import') return;
  const flags = new Map([[argv[3], argv[4]], [argv[5], argv[6]]]);
  const database = flags.get('--database'), directory = flags.get('--directory');
  if (database && directory) return { database, directory };
}

async function openOwnedDatabase(path, existing) {
  let db;
  try {
    if (!process.permission.has('fs.write', path)) throw Error();
    let expected = existing;
    if (expected === undefined) {
      const file = await open(path, 'wx');
      try { expected = await file.stat({ bigint: true }); } finally { await file.close(); }
    }
    const bound = async () => {
      const current = await lstat(path, { bigint: true });
      return current.isFile() && sameFile(current, expected) && await realpath(path) === path;
    };
    if (!await bound()) throw Error();
    db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    if (!await bound()) throw Error();
    db.exec('PRAGMA busy_timeout = 5000');
    return db;
  } catch {
    db?.close();
    throw Error(createFailure);
  }
}

async function run() {
  const args = argumentsForImport(process.argv.slice(2));
  if (process.permission === undefined || args === undefined) {
    process.stderr.write('Private Agent Data import unavailable.\n');
    return 2;
  }
  try {
    const { database, root, existing, source } = await resolveImportPaths(args.database, args.directory);
    const db = await openOwnedDatabase(database, existing);
    let receipt;
    try {
      receipt = await importAgentDataSqlite(db, root, () => scanImportSources(root, source), {
        newStoreId: () => randomUUID().replaceAll('-', ''),
        sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
      }, () => new Date().toISOString().replace(/Z$/u, '+00:00'),
      () => new Promise(resolve => setImmediate(resolve)));
    } finally {
      db.close();
    }
    process.stdout.write(receipt);
    return 0;
  } catch (error) {
    const command = 'healthmd data import';
    const help = command + ' --help';
    writeDesktopJson({
      command, error: 'data_import_failed', help_command: help,
      message: knownFailures.has(error?.message) ? error.message : complete,
      next_actions: [
        { action: 'Verify that every path is absolute and points at the intended store and upload files; rejected upload receipts are protocol outcomes, not failures.' },
        { command: 'healthmd data', description: 'List the local Agent Data store commands.' },
        { command: help, description: 'Review accepted arguments and examples.' },
      ],
      schema: 'healthmd.cli_error', schema_version: 1, status: 'failure',
    }, process);
    return 1;
  }
}

process.exitCode = await run();
