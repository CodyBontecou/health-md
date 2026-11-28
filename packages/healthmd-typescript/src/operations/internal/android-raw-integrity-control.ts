import { decodeBase64UrlNoPad } from '../../encoding/base64-url-decode.js';
import { decodeUtf8, encodeUtf8 } from '../../encoding/utf8.js';
import type { ByteSink } from '../../encoding/types.js';
import type { ShadowSha256Port } from '../android-frozen-daily-shadow.types.js';
import {
  verifyAndroidRawSnapshotV1Json,
  verifyAndroidRawSnapshotV1Ndjson,
  writeAndroidRawSnapshotV1LogicalPreimage,
  writeAndroidRawSnapshotV1ManifestPreimage,
  writeAndroidRawSnapshotV1RecordPreimage,
} from '../android-raw-snapshot-v1-integrity.js';

const maximumBytes = 65_536;
const operation = 'android-raw-integrity-v1';

function inputBytes(text: unknown): Uint8Array {
  if (typeof text !== 'string') throw Error(operation);
  const bytes = encodeUtf8(text);
  if (!bytes) throw Error(operation);
  return bytes;
}

function rows(value: unknown): Uint8Array[] {
  if (!Array.isArray(value) || value.length > 32) throw Error(operation);
  return value.map(inputBytes);
}

function renderDocument(format: string, frame: readonly unknown[]): string {
  const [header, records, issues, manifest] = frame;
  const validItem = (item: unknown): item is string =>
    typeof item === 'string' && item.startsWith('{') && item.endsWith('}') && !/[\r\n]/u.test(item);
  const validRows = (items: unknown): items is string[] =>
    Array.isArray(items) && items.length <= 32 && items.every(validItem);
  if (!validItem(header) || !validRows(records) || !validRows(issues) || !validItem(manifest)) throw Error(operation);
  if (format === 'json') {
    return `{"header":${header},"records":[${records.join(',')}],"issues":[${issues.join(',')}],"manifest":${manifest}}`;
  }
  const line = (kind: 'header' | 'record' | 'issue' | 'manifest', value: string) =>
    kind === 'header' || kind === 'issue'
      ? `{"${kind}":${value},"kind":"${kind}"}\n`
      : `{"kind":"${kind}","${kind}":${value}}\n`;
  return line('header', header) + records.map(value => line('record', value)).join('') +
    issues.map(value => line('issue', value)).join('') + line('manifest', manifest);
}

export function createAndroidRawIntegrityControl(ports: {
  readonly sha256: ShadowSha256Port;
  readonly yieldToHost: () => Promise<void>;
}) {
  let cancelled = false;
  let running = false;
  function check() {
    if (cancelled) throw Error(operation);
  }
  const options = { maximumBytes, async yieldToHost() { check(); await ports.yieldToHost(); check(); } };

  async function checksum(write: (sink: ByteSink) => Promise<void>): Promise<string> {
    check();
    const handle = await ports.sha256.create();
    let finished = false;
    try {
      await write({ async write(bytes) { check(); await ports.sha256.update(handle, bytes); } });
      check();
      const value = await ports.sha256.finish(handle);
      finished = true;
      check();
      if (!/^[0-9a-f]{64}$/.test(value)) throw Error(operation);
      return value;
    } finally {
      if (!finished) await ports.sha256.discard(handle);
    }
  }

  return {
    async execute(request: string, chunk: string): Promise<string> {
      const refused = () => JSON.stringify({ ok: false, error: {
        stage: 'host', code: 'raw_integrity_comparison_rejected', message: 'raw_integrity_comparison_rejected',
      } });
      const verifyRequest = /^\["android-raw-verify-(json|ndjson)-v1","([0-9a-f]{64})"\]$/u.exec(request);
      const documentRequest = /^\["android-raw-document-v1","(json|ndjson)"\]$/u.exec(request);
      if (running || (!verifyRequest && !documentRequest && request !== JSON.stringify([operation])) || chunk.length > 87_384 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(chunk)) return refused();
      running = true;
      cancelled = false;
      try {
        const decoded = decodeBase64UrlNoPad(chunk.replace(/=+$/u, '').replaceAll('+', '-').replaceAll('/', '_'));
        if (verifyRequest && decoded && decoded.length <= maximumBytes) {
          const verify = verifyRequest[1] === 'json' ? verifyAndroidRawSnapshotV1Json : verifyAndroidRawSnapshotV1Ndjson;
          const result = await verify([decoded], ports.sha256, options, verifyRequest[2]!);
          check();
          return JSON.stringify({ ok: true, result: [result.artifactSha256, result.logicalSha256] });
        }
        const text = decoded && decoded.length <= maximumBytes ? decodeUtf8(decoded) : undefined;
        if (!text) return refused();
        const frame: unknown = JSON.parse(text);
        if (!Array.isArray(frame) || frame.length !== 4) return refused();
        if (documentRequest) {
          const document = renderDocument(documentRequest[1]!, frame);
          const bytes = encodeUtf8(document);
          if (!bytes || bytes.length > 32_768) return refused();
          await options.yieldToHost();
          return JSON.stringify({ ok: true, result: [document] });
        }
        const [header, records, issues, manifest] = frame;
        const source = { header: inputBytes(header), records: rows(records), issues: rows(issues) };
        const manifestBytes = inputBytes(manifest);
        const logical = await checksum(sink => writeAndroidRawSnapshotV1LogicalPreimage(source, sink, options));
        const manifestHash = await checksum(sink => writeAndroidRawSnapshotV1ManifestPreimage(manifestBytes, sink, options));
        const recordHashes: string[] = [];
        for (const record of source.records) {
          recordHashes.push(await checksum(sink => writeAndroidRawSnapshotV1RecordPreimage(record, sink, options)));
        }
        return JSON.stringify({ ok: true, result: [logical, manifestHash, recordHashes] });
      } catch {
        return refused();
      } finally {
        running = false;
      }
    },
    cancel() { cancelled = true; },
  };
}
