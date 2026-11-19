import { dataFields, ownedBytes, sameBytes, canonical } from './internal/native-query.js';
import { losslessJson } from '../encoding/json.js';
import type { JsonValue } from '../encoding/types.js';
import { writeDesktopJson } from './json.js';

/** Native alone authenticates the peer, binds request UUID and validates rejection fields. */
export interface NativeValidatedCoverageRejectionCapability {
  readonly schema: 'healthmd.native_validated_coverage_rejection_query';
  readonly schemaVersion: 1;
  queryValidatedRejection(queryJsonUtf8: Uint8Array): Promise<unknown>;
}

export class PrivateIosV3QueryRejectedScope extends Error {
  constructor() {
    super('Private native query rejection unavailable.');
    this.name = 'PrivateIosV3QueryRejectedScope';
  }
}
const unavailable = (): never => { throw new PrivateIosV3QueryRejectedScope(); };
const tick = async (): Promise<void> => {};
const text = (value: string): JsonValue => ({ kind: 'string', value });
const number = (lexeme: string): JsonValue => ({ kind: 'number', lexeme });
const object = (entries: readonly (readonly [string, JsonValue])[]): JsonValue => ({
  kind: 'object', entries: entries.map(([key, value]) => ({ key, value })),
});

function allAvailableArguments(value: JsonValue): void {
  if (value.kind !== 'object') return unavailable();
  const fields = new Map<string, JsonValue>();
  for (const entry of value.entries) {
    if (entry.key !== 'dates' && entry.key !== 'metrics') return unavailable();
    fields.set(entry.key, entry.value); // Existing serde_json::Value duplicate-last-wins.
  }
  if (fields.size !== 2) return unavailable();
  for (const selector of fields.values()) {
    if (selector.kind !== 'object') return unavailable();
    const members = new Map<string, JsonValue>();
    for (const entry of selector.entries) {
      if (entry.key !== 'type') return unavailable();
      members.set(entry.key, entry.value);
    }
    const type = members.get('type');
    if (members.size !== 1 || type?.kind !== 'string' || type.value !== 'all_available') return unavailable();
  }
}

/** Fixed private captured profile; neither an alternate native validator nor a public route. */
export async function executePrivateQueryRejected(
  argumentsUtf8: Uint8Array,
  capability: NativeValidatedCoverageRejectionCapability,
): Promise<Readonly<{ stdout: string; stderr: ''; exitCode: 1 }>> {
  try {
    const input = ownedBytes(argumentsUtf8, 8_192); // Private profile bound, not a public CLI quota.
    const native = dataFields(capability, ['schema', 'schemaVersion', 'queryValidatedRejection']);
    if (!Object.isFrozen(capability) || native.schema !== 'healthmd.native_validated_coverage_rejection_query' ||
        native.schemaVersion !== 1 || typeof native.queryValidatedRejection !== 'function') return unavailable();
    const parsed = await losslessJson.parse(input, { maximumBytes: 8_192, yieldToHost: tick });
    if (!parsed.ok) return unavailable();
    allAvailableArguments(parsed.value);
    const all = (): JsonValue => object([['type', text('all_available')]]);
    // Source query_invocation(healthmd_coverage), with precisely the captured default page.
    const request = await canonical(object([
      ['schema', text('healthmd.query_request')], ['schema_version', number('1')],
      ['dates', all()], ['metrics', all()], ['sources', all()],
      ['operation', object([['type', text('coverage')]])],
      ['page', object([['cursor', { kind: 'null' }], ['max_bytes', number('262144')], ['max_items', number('250')]])],
    ]));
    const raw = await Reflect.apply(native.queryValidatedRejection, capability, [ownedBytes(request, 8_192)]);
    const reply = dataFields(raw, ['schema', 'schemaVersion', 'queryJsonUtf8', 'code', 'message', 'retryable']);
    if (reply.schema !== 'healthmd.native_validated_query_rejection' || reply.schemaVersion !== 1) return unavailable();
    const boundQuery = ownedBytes(reply.queryJsonUtf8, 8_192);
    if (!sameBytes(boundQuery, request) || reply.code !== 'query_unavailable' ||
        reply.message !== 'The iPhone could not complete the direct query.' || reply.retryable !== true) return unavailable();
    // Native maps peer code/message to ClientError::QueryRejected; direct_backend replaces
    // its diagnostic, direct_query maps the backend code, then guidance::command_error
    // supplies this exact CLI context and recovery actions. No peer diagnostic is forwarded.
    const value = {
      schema: 'healthmd.cli_error', schema_version: 1, status: 'failure',
      error: 'healthmd_query_failed', command: 'healthmd query', help_command: 'healthmd query --help',
      message: 'The iPhone rejected the bounded query. Check dates, metrics, and readiness.',
      next_actions: [
        { action: 'Keep Health.md open in the foreground on the paired mobile source.' },
        { command: 'healthmd status', description: 'Check pairing, transport, protected-data, and source readiness.' },
        { command: 'healthmd direct devices', description: 'Inspect local pairing and select a device explicitly when needed.' },
      ],
    };
    let stdout = '';
    writeDesktopJson(value, {
      stdout: { write(part) { stdout += part; } },
      stderr: { write() { return unavailable(); } },
    });
    return Object.freeze({ stdout, stderr: '', exitCode: 1 });
  } catch {
    return unavailable();
  }
}
