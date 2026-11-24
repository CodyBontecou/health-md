import { scanAgentDataDirectory, buildAgentDataDirectoryIndex } from './agent-data-directory-index.mjs';
import { openAgentDataExternalCache, openAgentDataExternalIndex } from './agent-data-external-cache.mjs';

export function openAgentDataDirectoryCache(root, indexPath, grant) {
  return openAgentDataExternalCache(indexPath, { root, grant });
}

export function openAgentDataDirectoryIndex(root, source, cache) {
  return openAgentDataExternalIndex(() => scanAgentDataDirectory(root, source),
    scan => buildAgentDataDirectoryIndex(root, source, scan), cache);
}
