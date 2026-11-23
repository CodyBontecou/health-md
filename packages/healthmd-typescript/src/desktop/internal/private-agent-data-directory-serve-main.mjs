import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { openAgentDataDirectoryCache } from './agent-data-directory-cache.mjs';
import { isWithinDirectory } from './agent-data-directory-bytes.mjs';
import { openAgentDataDirectoryRead } from './agent-data-directory-read.mjs';
import { serveBoundAgentDataStdio } from './agent-data-stdio.js';
import { boundServePath, openError, privateAgentDataStdioSession, privateServePaths, readServeGrant } from './private-agent-data-serve-cli.mjs';

const openFailures = new Set([
  'no private data directory is available',
  'the Agent Data index path must be absolute',
  'the Agent Data index path has no parent directory',
  'the Agent Data index path must not be a symlink',
  'the Agent Data index must be stored outside the export directory',
  'the Agent Data index must be stored outside the grant file',
  'the Agent Data index directory is inaccessible',
  'the private Agent Data directory could not be created',
  'the private Agent Data directory could not be restricted',
  'the Agent Data index could not be created',
  'the Agent Data index could not be encoded',
  'the Agent Data index could not be written',
  'the Agent Data index could not be committed',
  'the Agent Data directory exceeds the supported nesting depth',
  'the Agent Data directory could not be scanned',
  'the Agent Data directory changed during indexing',
  'the Agent Data directory contains too many candidate files',
  'an Agent Data artifact path exceeds the supported bound',
]);

function defaultIndexPath(root) {
  const home = homedir();
  const platformBase = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_DATA_HOME;
  let base;
  if (process.platform === 'darwin' && isAbsolute(home ?? '')) base = join(home, 'Library', 'Application Support');
  else if (process.platform !== 'darwin' && isAbsolute(platformBase ?? '')) base = platformBase;
  else if (process.platform !== 'win32' && isAbsolute(home ?? '')) base = join(home, '.local', 'share');
  if (!base) throw Error('no private data directory is available');
  const binding = createHash('sha256').update(root).digest('hex');
  return join(base, 'Health.md', 'CLI', 'AgentData', 'v1', 'indexes', binding + '.json');
}

async function take(paths) {
  const root = await boundServePath(paths.directory, 'directory');
  const grant = await boundServePath(paths.grant, 'grant');
  if (isWithinDirectory(root.path, grant.path)) throw openError('the Agent Data grant must be stored outside the export directory');
  const grantJson = await readServeGrant(grant);
  try {
    const records = await openAgentDataDirectoryRead(root.path, root.stat, grantJson, () =>
      openAgentDataDirectoryCache(root.path, paths.index ?? defaultIndexPath(root.path), grant));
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
