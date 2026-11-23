import { resolveImportPaths, scanImportSources } from './agent-data-import-filesystem.mjs';
import { importAgentDataSqlite } from './agent-data-sqlite-import.js';
import { identity, now, openOwnedDatabase, runPrivateAgentDataFilesystemCli, yieldToHost } from './private-agent-data-filesystem-cli.mjs';

process.exitCode = await runPrivateAgentDataFilesystemCli('import', ['--database', '--directory'], async (path, directory) => {
  const { database, root, existing, source } = await resolveImportPaths(path, directory);
  const db = await openOwnedDatabase(database, existing);
  try {
    return await importAgentDataSqlite(db, root, () => scanImportSources(root, source), identity, now, yieldToHost);
  } finally {
    db.close();
  }
});
