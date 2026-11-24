import { buildAgentDataExternalIndex, externalSourceFingerprint } from './agent-data-external-index.mjs';
import { scanImportSources } from './agent-data-import-filesystem.mjs';

export { serializeAgentDataExternalIndex as serializeAgentDataDirectoryIndex } from './agent-data-external-index.mjs';

export async function scanAgentDataDirectory(root, source) {
  return externalSourceFingerprint(await scanImportSources(root, source), 'directory');
}

export function buildAgentDataDirectoryIndex(root, source, admitted) {
  return buildAgentDataExternalIndex(admitted, () => scanAgentDataDirectory(root, source),
    'the Agent Data directory changed during indexing');
}
