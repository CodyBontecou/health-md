import { exactScalars } from '../encoding/numbers.js';
import { decodeAgentDataIngestManifest, type AgentDataIngestManifest } from './agent-data-ingest-manifest.js';

const maximumRequestBytes = 67_108_864 + 65_536;
const manifestLineBound = 1_048_577;
const mediaType = 'application/x-healthmd-agent-data-ingest';
const malformed = 'the ingestion request could not be parsed; v1 accepts HTTP/1.1 requests only';

export interface AdmittedIngestRequest {
  readonly method: string;
  readonly path: string;
  /** The native HTTP owner has normalized the header names and admitted Host and Origin. */
  readonly headers: readonly (readonly [name: string, value: string])[];
  readBody(length: number): Promise<Uint8Array | undefined>;
}

type GatewayPreparation =
  | { readonly kind: 'transport_error'; readonly status: number; readonly body: { code: string; message: string } }
  | { readonly kind: 'closed' }
  | { readonly kind: 'manifest_refusal'; readonly code: 'manifest_incomplete' | 'transient' }
  | { readonly kind: 'upload'; readonly manifest: AgentDataIngestManifest; readonly artifact: Uint8Array };

function transportError(status: number, code: string, message: string): GatewayPreparation {
  return { kind: 'transport_error', status, body: { code, message } };
}

// Match Rust's Unicode whitespace trimming and ASCII-only header case folding.
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const asciiLower = (value: string) => value.replace(/[A-Z]/g, char => char.toLowerCase());

/** Prepare one request after native HTTP authority admission and before store access. */
export async function prepareAgentDataIngestRequest(
  request: AdmittedIngestRequest,
  yieldToHost: () => Promise<void>,
): Promise<GatewayPreparation> {
  if (request.path !== '/v1/ingest') {
    return transportError(404, 'not_found', 'the ingestion gateway serves only POST /v1/ingest');
  }
  if (request.method !== 'POST') {
    return transportError(405, 'method_not_allowed', 'the ingestion gateway accepts only POST requests');
  }
  if (request.headers.some(([name]) => name === 'transfer-encoding')) {
    return transportError(400, 'chunked_encoding_unsupported',
      'chunked transfer encoding is not supported in v1; send an exact Content-Length body');
  }
  const lengths = request.headers.filter(([name]) => name === 'content-length');
  const lengthText = lengths.length === 1 ? lengths[0]![1] : '';
  const digits = lengthText.startsWith('+') ? lengthText.slice(1) : lengthText;
  const count = digits.length > 0 && !/[^0-9]/.test(digits)
    ? exactScalars.parseU64(digits.replace(/^0+/, '') || '0') : undefined;
  if (count === undefined) return transportError(400, 'bad_request', malformed);
  if (count > BigInt(maximumRequestBytes)) {
    return transportError(413, 'payload_too_large', 'the ingestion request exceeds the 64 MiB artifact body bound');
  }
  const contentType = request.headers.find(([name]) => name === 'content-type')?.[1];
  if (contentType === undefined || asciiLower(trim(contentType.split(';', 1)[0]!)) !== mediaType) {
    return transportError(415, 'unsupported_media_type',
      'the ingestion gateway requires the application/x-healthmd-agent-data-ingest media type');
  }

  const length = Number(count);
  const body = await request.readBody(length);
  if (body === undefined || body.byteLength !== length) return { kind: 'closed' };
  const newline = body.subarray(0, manifestLineBound).indexOf(10);
  if (newline === -1) return { kind: 'manifest_refusal', code: 'manifest_incomplete' };
  const parsed = await decodeAgentDataIngestManifest(body.subarray(0, newline), 'gateway', yieldToHost);
  if (parsed.status === 'rejected') return { kind: 'manifest_refusal', code: parsed.code };
  return { kind: 'upload', manifest: parsed.manifest, artifact: body.subarray(newline + 1) };
}
