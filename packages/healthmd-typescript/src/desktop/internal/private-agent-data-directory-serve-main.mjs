import { createHash } from 'node:crypto';
import { openAgentDataDirectoryCache } from './agent-data-directory-cache.mjs';
import { isWithinDirectory } from './agent-data-directory-bytes.mjs';
import { openAgentDataDirectoryRead } from './agent-data-directory-read.mjs';
import { serveBoundAgentDataStdio } from './agent-data-stdio.js';
import { boundServePath, cacheOpenFailures, defaultAgentDataIndexPath, openError, privateAgentDataStdioSession, privateServePaths, readServeGrant } from './private-agent-data-serve-cli.mjs';

const openFailures = new Set([
  ...cacheOpenFailures,
  'the Agent Data index must be stored outside the export directory',
  'the Agent Data directory exceeds the supported nesting depth',
  'the Agent Data directory could not be scanned',
  'the Agent Data directory changed during indexing',
  'the Agent Data directory contains too many candidate files',
  'an Agent Data artifact path exceeds the supported bound',
]);

async function take(paths) {
  const root = await boundServePath(paths.directory, 'directory');
  const grant = await boundServePath(paths.grant, 'grant');
  if (isWithinDirectory(root.path, grant.path)) throw openError('the Agent Data grant must be stored outside the export directory');
  const grantJson = await readServeGrant(grant);
  try {
    const records = await openAgentDataDirectoryRead(root.path, root.stat, grantJson, () =>
      openAgentDataDirectoryCache(root.path, paths.index ?? defaultAgentDataIndexPath(createHash('sha256').update(root.path).digest('hex')), grant));
    return privateAgentDataStdioSession(records);
  } catch (error) {
    if (openFailures.has(error?.message)) throw openError(error.message);
    throw error;
  }
}

const paths = privateServePaths(process.argv.slice(2), 'directory', ['index']);
if (process.permission === undefined || paths === undefined) {
  process.stderr.write('Private Agent Data directory serve unavailable.\n');
  process.exitCode = 2;
} else {
  const role = 'private_local_agent_data_directory_stdio';
  process.exitCode = await serveBoundAgentDataStdio(Object.freeze({ role, take: () => take(paths) }), process);
}
