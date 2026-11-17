import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const input = new URL('../tests/fixtures/rust188-lowercase-tables-v1.json', import.meta.url);
const output = new URL('../src/generated/device-name-order-policy.ts', import.meta.url);
const bytes = readFileSync(input);
if (createHash('sha256').update(bytes).digest('hex') !== '0e6102bb7ee822db29c48bfd7bb640558981b1dba75a671dfad9b561ac4debb0') {
  throw Error('Immutable native device-order policy changed');
}
const fixture = JSON.parse(bytes);
if (fixture.unicode_version !== '16.0.0' || fixture.inference_crosscheck_errors !== 0 ||
    JSON.stringify(fixture.context_changed_scalars) !== '[931]') throw Error('Unexpected native lowercase policy');
const policy = {
  format_version: 1, rust_version: '1.88.0', unicode_version: '16.0.0',
  changed_scalar_lowercase: fixture.changed_scalar_lowercase.map(({ codepoint, lowercase }) =>
    [codepoint, Array.from(lowercase, scalar => scalar.codePointAt(0))]),
  effective_cased: fixture.effective_cased,
  effective_case_ignorable: fixture.effective_case_ignorable,
};
const source = `// Generated from immutable Rust 1.88 public-API characterization. Do not edit.
// Default lowercase only; distinct from render path normalization/casefold tables.
export interface DeviceNameOrderPolicy {
  readonly format_version: 1;
  readonly rust_version: "1.88.0";
  readonly unicode_version: "16.0.0";
  readonly changed_scalar_lowercase: readonly (readonly [number, readonly number[]])[];
  readonly effective_cased: readonly number[];
  readonly effective_case_ignorable: readonly number[];
}
export const deviceNameOrderPolicy: DeviceNameOrderPolicy = ${JSON.stringify(policy)};
`;
if (process.argv.slice(2).some(value => value !== '--check')) throw Error('Usage: generate-device-order.mjs [--check]');
if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== source) throw Error('Native device-order policy drift');
} else writeFileSync(output, source);
