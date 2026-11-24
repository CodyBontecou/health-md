import { openAgentDataDirectoryBytes } from './agent-data-directory-bytes.mjs';
import { openAgentDataDirectoryIndex } from './agent-data-directory-cache.mjs';
import { openAgentDataExternalRead } from './agent-data-external-read.mjs';

export function openAgentDataDirectoryRead(root, source, grantJson, openCache) {
  return openAgentDataExternalRead('directory', grantJson, async () => ({
    index: await openAgentDataDirectoryIndex(root, source, await openCache()),
    byteSource: openAgentDataDirectoryBytes(root, source),
  }));
}
