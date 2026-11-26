// Private mechanical input; Rust remains the incumbent policy authority during shadow coexistence.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const inputSha256 = '0e1d8359b87ad2dcc5a5d1ba8013024025befc18f07574b7d4b94959b205e1f6';
const ownerPins = {
  "packages/healthmd-core-rust/Cargo.lock": "170a5432597cb057c398cb44b91bb2449bd26ba4fe085eced8671d51fc29af58",
  "packages/healthmd-core-rust/crates/healthmd-core/src/lib.rs": "0e7546613f475b201f8f6c2fe1a64a7b3ad531b3eed91a6c1df2d9af7d206fc2",
  "packages/healthmd-core-rust/crates/healthmd-core/src/semantic.rs": "7155d5b761f4dbebe7fd74656d20da7c35fbec6209c9fc49b5c1da37d5513b84",
  "packages/healthmd-core-rust/crates/healthmd-core/src/render/mod.rs": "2c66c85a94a3705dd3aa200d7a422aa0162986d5dc8feecf12ae32a3f4dd4e32",
  "packages/healthmd-core-rust/crates/healthmd-core/src/render/artifact_plan.rs": "986913e90e031b32f114c73ad52fa95511d78fdc13ef500f12fe81bd4a7614c7"
};
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
export function loadUnicodeRenderPolicy(repositoryRoot) {
  for (const [path, expected] of Object.entries(ownerPins)) {
    if (sha256(readFileSync(new URL(path, repositoryRoot))) !== expected) {
      throw Error('Render Unicode/policy owner drift: ' + path);
    }
  }
  const bytes = readFileSync(new URL('../inputs/unicode-render-policy-v1.json', import.meta.url));
  if (sha256(bytes) !== inputSha256) throw Error('Render Unicode/policy input drift');
  const input = JSON.parse(bytes);
  if (input.schema !== 'healthmd.migration_unicode_tables' || input.format_version !== 1
      || JSON.stringify(input.normalization_unicode_version) !== '[17,0,0]'
      || JSON.stringify(input.casefold_unicode_version) !== '[9,0,0]'
      || input.semantic_result_core_api_version !== 3) throw Error('Render Unicode/policy metadata mismatch');
  return input;
}
