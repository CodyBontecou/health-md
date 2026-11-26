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
  "apps/cli/crates/healthmd-cli/src/main.rs": "ea20e36c5310e1478c7c2a1c14b3be6a3bf498897064a7958c3ba358c3620038",
  "apps/cli/crates/healthmd-cli/src/offline_schema_shadow.rs": "e4380872609c346f8061340fe0aba849c7a3e8aa750825ebe4a7f6e44283ee2a",
  "apps/cli/crates/healthmd-cli/src/installed_offline_schema_shadow.rs": "4ba49546d88d2157edfae99072e95d07b1d46fa2e8c1a52eb175bbdb37edd556",
  "apps/cli/crates/healthmd-cli/src/lib.rs": "f157d3190b4848a8806ba5335b9d0c7ac381a5858d4f17f2659643244eac420e",
  "apps/cli/crates/healthmd-cli/src/mcp/mod.rs": "b6a50621c382827377a1bb2cd467e453b0b0f46d5750b8be3a4edd0357d3f198",
  "apps/cli/crates/healthmd-cli/src/guidance.rs": "43f1cb58c1b0aef62e9075232d8cf59eb31ad988e63c1ef5f06a333a219509f9",
  "apps/cli/Cargo.toml": "a88aefd81fb8543a51a25cbfb5fb3e027522f2629f73bb70a3b876b3f7dd4b15",
  "apps/cli/Cargo.lock": "104bfcb3bc5dabfe303aaef81b6d94c8e5289e938bb7fd5ba2371ef10007dda8",
  "apps/cli/rust-toolchain.toml": "980c9752cb40dca3265ce4e3e31de1c369b469c9837be059b806ea93fe76799d",
  "apps/cli/crates/healthmd-operations/Cargo.toml": "174e82e56036f8b36497121e413117fd931d3b236265ca39506802e41a8bdf04",
  "apps/cli/crates/healthmd-mcp/Cargo.toml": "1b9407688c4f3005bf05b91e5955d26afd10d74ec2c1662d2bc23fe2128d7a2e",
  "apps/cli/crates/healthmd-client/Cargo.toml": "a7371960b3f51948836abbdad9af8a0b92804225431ecb6095cb15bdbccfe32d",
  "apps/cli/crates/healthmd-cli/Cargo.toml": "d34ee47a060f7b5aa34b37285069d950792bec56b7a54d5bd49791061fe9d139",
  "packages/healthmd-core-rust/crates/healthmd-core/Cargo.toml": "2ee140e20c3f5fa8ef03804d05998d369807ca487c11ca11656a532d939ff623",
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
