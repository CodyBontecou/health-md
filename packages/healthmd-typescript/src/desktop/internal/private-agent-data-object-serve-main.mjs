import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { exactScalars } from '../../encoding/numbers.js';
import { openAgentDataExternalCache } from './agent-data-external-cache.mjs';
import { readBoundFile } from './agent-data-filesystem.mjs';
import { openAgentDataObjectRead } from './agent-data-object-read.mjs';
import { openAgentDataObjectRequestPlans } from './agent-data-object-requests.mjs';
import { bindAgentDataObjectTransport } from './agent-data-object-transport.mjs';
import { serveBoundAgentDataStdio } from './agent-data-stdio.js';
import { boundServePath, cacheOpenFailures, defaultAgentDataIndexPath, openError,
  privateAgentDataStdioSession, privateServePaths, readServeGrant } from './private-agent-data-serve-cli.mjs';

const openFailures = new Set([
  ...cacheOpenFailures,
  'the object store URL must be an http:// or https:// endpoint',
  'the object store URL must be a bare endpoint without a path',
  'the object store URL must use https for non-loopback hosts; http:// is accepted only for loopback endpoints',
  'the object store bucket name is invalid',
  'the object store prefix is invalid',
  'the object store credentials are not configured; set HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID and HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY',
  'the object store credentials are invalid',
  'the object store CA certificate path must be absolute',
  'the object store CA certificate could not be read',
  'the object store CA certificate is not valid PEM',
  'the object store TLS connection failed',
  'the object store endpoint could not be reached',
  'the object store rejected the request',
  'the object store object was not found',
  'the object store response was invalid',
  'the object store contains too many candidate objects',
  'an Agent Data artifact key exceeds the supported bound',
  'the object store changed during indexing',
]);

async function optionalCa(path) {
  if (path === undefined) return;
  if (!isAbsolute(path)) throw Error('the object store CA certificate path must be absolute');
  try {
    const permission = process.permission;
    if (!permission.has('fs.read', path)) throw Error();
    const physical = await realpath(path);
    if (!permission.has('fs.read', physical)) throw Error();
    const state = await lstat(physical, { bigint: true });
    if (!state.isFile() || state.size > 1_048_576n) throw Error();
    const bytes = await readBoundFile(Buffer.from(physical), state);
    const text = bytes instanceof Uint8Array ? exactScalars.decodeUtf8(bytes) : undefined;
    if (text === undefined) throw Error();
    return text;
  } catch { throw Error('the object store CA certificate could not be read'); }
}

async function take(paths) {
  let signer;
  let store;
  try {
    signer = openAgentDataObjectRequestPlans(paths['object-store-url'], paths.bucket, paths.prefix, {
      accessKeyId: process.env.HEALTHMD_OBJECT_STORE_ACCESS_KEY_ID,
      secretAccessKey: process.env.HEALTHMD_OBJECT_STORE_SECRET_ACCESS_KEY,
    });
    const ca = signer.endpoint.protocol === 'https' ? await optionalCa(process.env.HEALTHMD_OBJECT_STORE_CA_CERT) : undefined;
    store = bindAgentDataObjectTransport(signer, ca);
    const bound = await boundServePath(paths.grant, 'grant');
    const grantJson = await readServeGrant(bound);
    const records = await openAgentDataObjectRead(store, grantJson, () =>
      openAgentDataExternalCache(paths.index ?? defaultAgentDataIndexPath(signer.binding), { grant: bound }));
    return privateAgentDataStdioSession(records);
  } catch (error) {
    if (store) store.close();
    else signer?.close();
    if (openFailures.has(error?.message)) throw openError(error.message);
    throw error;
  }
}

const paths = privateServePaths(process.argv.slice(2), 'object-store-url', ['bucket', 'prefix', 'index']);
if (process.permission === undefined || !paths?.bucket) {
  process.stderr.write('Private Agent Data object-store serve unavailable.\n');
  process.exitCode = 2;
} else {
  const role = 'private_local_agent_data_object_store_stdio';
  process.exitCode = await serveBoundAgentDataStdio(Object.freeze({ role, take: () => take(paths) }), process);
}
