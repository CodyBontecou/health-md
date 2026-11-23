// Offline build input only. Rust remains the descriptor/dispatch/serialization owner.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const DATA_CATALOG_INPUT_SHA256 = '7cead00b287cfa2a742ca165a1ddd4f029c9117ba7e03a7a1218976a4d7ba6b4';
export const DATA_CATALOG_STDOUT_SHA256 = 'd52375c72c10b466c7e86faf6cff4630354a3821371108f913fce7cb0c0dc8a0';
// The immutable input preserves its original four semantic-owner pins. Additional dispatch,
// re-export, serialization and dependency-feature guards live here without editing provenance
// or expected transcripts. Changes require review/live verification, never an automatic update.
const additionalOwnerPins = {
  "apps/cli/crates/healthmd-operations/src/lib.rs": "e0133c01d1efeb818e0d5b94bfc70958b70d942983a40aaf27a6b6a17eb73191",
  "apps/cli/crates/healthmd-mcp/src/catalog.rs": "ffd8ca6b18a2fef82d617d3b60d5d8efa4b14f61bbc7ff4ff2d7a76390f72d19",
  "apps/cli/crates/healthmd-mcp/src/lib.rs": "27d6f02c69b86bc86500b01b568dd2669530ae8311890b47bc220d76d95e0430",
  "apps/cli/crates/healthmd-cli/src/main.rs": "89b65e61a3c0c44384d69b044950ef4f47d452765d03eae1200cedabfea98fc8",
  "apps/cli/crates/healthmd-cli/src/offline_schema_shadow.rs": "e4380872609c346f8061340fe0aba849c7a3e8aa750825ebe4a7f6e44283ee2a",
  "apps/cli/crates/healthmd-cli/src/installed_offline_schema_shadow.rs": "4ba49546d88d2157edfae99072e95d07b1d46fa2e8c1a52eb175bbdb37edd556",
  "apps/cli/crates/healthmd-cli/src/lib.rs": "be270ae7a346a69c3383da5669eae51992c137e2e2d1f719a06a9153bb1ded50",
  "apps/cli/crates/healthmd-cli/src/mcp/mod.rs": "190b7874c9baa59c8120f95b4b5a8152aa4915f6ed2f676a8135028fb8451699",
  "apps/cli/crates/healthmd-cli/src/guidance.rs": "43f1cb58c1b0aef62e9075232d8cf59eb31ad988e63c1ef5f06a333a219509f9",
  "apps/cli/Cargo.toml": "a88aefd81fb8543a51a25cbfb5fb3e027522f2629f73bb70a3b876b3f7dd4b15",
  "apps/cli/Cargo.lock": "104bfcb3bc5dabfe303aaef81b6d94c8e5289e938bb7fd5ba2371ef10007dda8",
  "apps/cli/rust-toolchain.toml": "980c9752cb40dca3265ce4e3e31de1c369b469c9837be059b806ea93fe76799d",
  "apps/cli/crates/healthmd-operations/Cargo.toml": "174e82e56036f8b36497121e413117fd931d3b236265ca39506802e41a8bdf04",
  "apps/cli/crates/healthmd-mcp/Cargo.toml": "5affa065eafbd19d846b0aa27b713bbd0320fa0d552e7beb9827f6dcac5a9c66",
  "apps/cli/crates/healthmd-client/Cargo.toml": "ea9aec7e4d995b0a1424f99e5af72ff272806588166e397ee9b2ac285a5443b5",
  "apps/cli/crates/healthmd-cli/Cargo.toml": "77c52a22847750959e6674b131282aacce1a610fef8f3504d8014a706db41295",
  "packages/healthmd-core-rust/crates/healthmd-core/Cargo.toml": "63536d8d221925c2428fd5febe40ed05f52fb640c4872fafba57625a269e2481",
  "packages/healthmd-core-rust/crates/healthmd-protocol/Cargo.toml": "14c8e442a1ef89c68b8c8c9694db9ec16ac93cc4d288c57a9a0d647fc700177f"
};
const semanticOwnerPaths = [
  'apps/cli/crates/healthmd-operations/src/registry.rs',
  'apps/cli/crates/healthmd-operations/src/model.rs',
  'apps/cli/crates/healthmd-operations/src/limits.rs',
  'apps/cli/crates/healthmd-operations/src/backend.rs',
];
const toolNames = ['healthmd_data_catalog', 'healthmd_data_records', 'healthmd_data_record_read',
  'healthmd_data_artifacts', 'healthmd_data_artifact_read'];
export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

/** Read/validate mechanical input. This never reads test goldens or executes the CLI. */
export function loadDataCatalogInput(repositoryRoot) {
  const bytes = readFileSync(new URL('../inputs/data-catalog-v1.json', import.meta.url));
  if (sha256(bytes) !== DATA_CATALOG_INPUT_SHA256) throw Error('Agent Data catalog input drift');
  const input = JSON.parse(bytes);
  if (input.format_version !== 1 || !/^[0-9a-f]{40}$/.test(input.source?.commit)
      || JSON.stringify(input.source.command) !== JSON.stringify(['healthmd', '--json', 'mcp', 'schema', '--data'])
      || JSON.stringify(Object.keys(input.source.owner_files)) !== JSON.stringify(semanticOwnerPaths)
      || JSON.stringify(input.tools.map(tool => tool.name)) !== JSON.stringify(toolNames)) {
    throw Error('Agent Data catalog input provenance is invalid');
  }
  for (const [path, expected] of Object.entries({ ...input.source.owner_files, ...additionalOwnerPins })) {
    if (sha256(readFileSync(new URL(path, repositoryRoot))) !== expected) {
      throw Error('Agent Data catalog owner drift: ' + path);
    }
  }
  return { input, bytes };
}
