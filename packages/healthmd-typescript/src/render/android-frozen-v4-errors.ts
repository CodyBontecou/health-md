import type { ExactScalarCodec } from '../encoding/types.js';
const messages = {
  render_config_too_large: 'render configuration exceeds the size limit',
  invalid_render_config: 'render configuration is invalid',
  semantic_result_too_large: 'completed semantic result exceeds the size limit',
  invalid_semantic_result: 'completed semantic result is invalid',
  unsupported_render_input_version: 'render input version is unsupported',
  unsupported_artifact_plan_version: 'artifact plan version is unsupported',
  unsupported_render_profile_revision: 'render profile revision is unsupported',
  render_batch_too_large: 'render batch exceeds the size limit',
  invalid_render_batch: 'render batch is invalid',
  render_sequence_invalid: 'render input sequence is invalid',
  render_limit_exceeded: 'render input exceeds a limit',
  render_presentation_mismatch: 'render presentation does not match semantic output',
  render_extension_not_retained: 'render extension payload is not retained',
  render_extension_selection_invalid: 'render extension selection is invalid',
  unsupported_render_operation: 'render operation is unsupported for the profile',
  invalid_artifact_path: 'artifact path is invalid',
  artifact_path_collision: 'artifact paths collide',
  invalid_artifact: 'artifact is invalid',
  artifact_too_large: 'artifact exceeds the inline size limit',
  artifact_limit_exceeded: 'artifact count exceeds the limit',
  inline_output_too_large: 'inline output exceeds the size limit',
  render_session_terminal: 'render session is terminal',
  render_cancelled: 'render operation was cancelled',
  render_serialization_failed: 'render serialization failed',
  host_scope_unsupported: 'shadow operation is unsupported'
} as const;
export type Code = keyof typeof messages;
export class RenderFailure extends Error {
  constructor(readonly code: Code) {
    super(messages[code]);
    this.name = 'RenderFailure';
  }
}
export function fail(code: Code): never {
  throw new RenderFailure(code);
}
export function utf8(value: string, s: ExactScalarCodec): Uint8Array {
  const bytes = s.encodeUtf8(value);
  if (!bytes) fail('render_serialization_failed');
  return bytes;
}
