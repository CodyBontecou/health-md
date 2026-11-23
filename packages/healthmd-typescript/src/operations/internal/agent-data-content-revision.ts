import { exactScalars } from '../../encoding/numbers.js';

const domain = 'healthmd.agent-data.sqlite.revision.v1\n';

export function agentDataContentRevisionInput(transcript: string): Uint8Array {
  const bytes = typeof transcript === 'string' ? exactScalars.encodeUtf8(domain + transcript) : undefined;
  if (bytes === undefined) throw Error('invalid native import revision');
  return bytes;
}
