import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { serializeDesktopJson } from '../json.js';
import { artifactFormat, readBoundFile, resolveAgentDataDatabasePath, sameFile } from './agent-data-filesystem.mjs';
import { ingestAgentDataSqlite } from './agent-data-sqlite-ingest.js';
import { identity, now, openOwnedDatabase, runPrivateAgentDataFilesystemCli, yieldToHost } from './private-agent-data-filesystem-cli.mjs';

const aliasFailure = 'the Agent Data database must be stored outside the upload files';

async function boundUpload(path) {
  const resolved = await realpath(path);
  if (!process.permission.has('fs.read', resolved)) throw Error();
  return { resolved, state: await lstat(resolved, { bigint: true }) };
}

async function verifySeparated(database, existing, uploads) {
  for (const path of uploads) {
    const resolved = await realpath(path).catch(() => undefined);
    if (resolved === database) throw Error(aliasFailure);
    if (resolved !== undefined && existing && process.permission.has('fs.read', resolved)) {
      const state = await lstat(resolved, { bigint: true }).catch(() => undefined);
      if (state && sameFile(existing, state)) throw Error(aliasFailure);
    }
  }
}

async function readUpload(path, store, maximum, declared) {
  const { resolved, state } = await boundUpload(path);
  if (!state.isFile() || sameFile(store, state)) return;
  if (declared !== undefined && state.size !== BigInt(declared)) return 'truncated';
  if (state.size > BigInt(maximum)) return;
  return readBoundFile(Buffer.from(resolved), state);
}

process.exitCode = await runPrivateAgentDataFilesystemCli('ingest',
  ['--database', '--manifest', '--artifact'], async (path, manifest, artifact) => {
    const { database, existing } = await resolveAgentDataDatabasePath(path);
    await verifySeparated(database, existing, [manifest, artifact]);
    if (!isAbsolute(manifest)) throw Error('the Agent Data manifest path must be absolute');
    if (!isAbsolute(artifact)) throw Error('the Agent Data artifact path must be absolute');
    const db = await openOwnedDatabase(database, existing);
    try {
      const store = await lstat(database, { bigint: true });
      const receipt = await ingestAgentDataSqlite(db, {
        surface: 'local', sourceFormat: artifactFormat(artifact),
        readManifest: async () => {
          const bytes = await readUpload(manifest, store, 1_048_576);
          return bytes === 'truncated' ? undefined : bytes;
        },
        readArtifact: declared => readUpload(artifact, store, declared, declared),
      }, identity, now, yieldToHost);
      return serializeDesktopJson(receipt, 2) + '\n';
    } finally {
      db.close();
    }
  });
