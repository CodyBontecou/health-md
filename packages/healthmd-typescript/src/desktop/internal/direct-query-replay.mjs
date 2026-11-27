import { createHash } from 'node:crypto';
import { runClosedDesktopCli } from '../closed-host.js';
import { decodePrivateBase64 as decode } from './private-json-frames.mjs';

/** Replay the pages already validated by the native standalone query and return an output receipt. */
export async function replayDirectQuery(initial) {
  const human = initial.version === 2;
  const expectedKeys = human ? 5 : 4;
  if (initial.role !== 'direct_query_replay' || (!human && initial.version !== 1) ||
      Object.keys(initial).length !== expectedKeys ||
      (!human && Object.hasOwn(initial, 'presentation')) || !Array.isArray(initial.argv) ||
      !initial.argv.every(word => typeof word === 'string') || !Array.isArray(initial.pages) ||
      initial.pages.length === 0 || initial.pages.length > 64) throw Error('invalid native query replay');
  const presentation = initial.presentation;
  if (human && (!presentation || Object.keys(presentation).length !== 3 ||
      typeof presentation.terminal !== 'boolean' || typeof presentation.color !== 'boolean' ||
      (presentation.columns !== null && typeof presentation.columns !== 'string'))) {
    throw Error('invalid native query presentation');
  }
  const argv = Object.freeze(initial.argv);
  const digest = createHash('sha256');
  let consumed = 0, stdoutBytes = 0, stderrBytes = 0;
  const exit = await runClosedDesktopCli(argv, {
    stdout: {
      isTTY: human && presentation.terminal,
      write(chunk) { stdoutBytes += Buffer.byteLength(chunk); digest.update(chunk); },
    },
    stderr: { write(chunk) { stderrBytes += Buffer.byteLength(chunk); } },
    ...(human ? { presentation: {
      color: presentation.color,
      ...(presentation.columns === null ? {} : { columns: presentation.columns }),
    } } : {}),
  }, {
    directQuery: Object.freeze({
      schema: 'healthmd.native_desktop_query', schemaVersion: 1, argv,
      async queryValidatedPage(query, detail) {
        const recorded = initial.pages[consumed];
        if (!recorded || Object.keys(recorded).length !== (human ? 4 : 3) || detail !== recorded.detail ||
            (human && typeof recorded.historyDisclosure !== 'string') ||
            !Buffer.from(query).equals(decode(recorded.query, 2_097_152))) {
          throw Error('unmatched native query replay');
        }
        const response = decode(recorded.response, 2_097_152);
        consumed++;
        return { schema: 'healthmd.native_validated_query_page', schemaVersion: 1,
          queryJsonUtf8: query, responseJsonUtf8: response,
          ...(human ? { historyDisclosure: recorded.historyDisclosure } : {}) };
      },
    }),
  });
  return { exit, stdoutBytes, stdoutSha256: digest.digest('hex'), stderrBytes, consumed };
}
