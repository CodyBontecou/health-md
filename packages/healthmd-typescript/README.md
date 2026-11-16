# TypeScript coexistence boundary

This preview implements exact-authority registry snapshots and offline LocalDirect
MCP schema discovery. Rust/native products remain authoritative. No export profile,
persisted engine pin, credential owner, protocol version or public artifact changes.
The migration architecture is [RFC-0007](../../docs/architecture/rfc-0007-typescript-react-native-migration.md).

Use the pinned Node release in `.node-version` and install this component separately:

```sh
cd packages/healthmd-typescript
npm ci
npm test
npm run check:oracle
npm run package:apple
node scripts/package-apple.mjs --check
```

The desktop differential test requires the source-matched incumbent binary:

```sh
cd apps/cli
cargo build -p healthmd-cli --bin healthmd --locked --offline
```

`npm test` builds, packs and installs the preview in an isolated temporary prefix,
then compares stdout, stderr and exit status for the catalog, all 21 named tools
and the unknown-tool error. Run `healthmd-js-preview --json mcp schema [tool]`
from the installed package. This separate executable has no pairing, MCP serving,
Agent Data, human-output or stateful commands. The incumbent unknown-tool message
mentions `--data`; the preview does not implement that option yet.

The portable operation `executeRegistryRequest` accepts one bounded JSON string
with `profile_id`, `registry_version` and `registry_sha256`. It returns exact compact
JSON. Unsupported authorities reject without fallback. Its generated inventory is
private, digest-checked at build time, and accepts no external registry data.
`dist/registry-host.js` exposes the same operation as
`HealthMdRegistryHost.execute(requestJSON)` without imports or runtime downloads.

Registry ownership remains in `healthmd-core-rust`; `npm run generate` mechanically
embeds the four retained inventories and incumbent direct catalog. Intentional
authority changes require contract review before updating generator pins.
`tests/fixtures/registry-oracle-v1.json` freezes independent Rust outputs as byte
lengths and SHA-256 digests at the recorded baseline. Never regenerate expectations
using TypeScript. `check:oracle` also compares exact strings to the live incumbent.

The Apple packaging script copies the generated offline artifact and immutable
oracle into the native package and checks for drift. Android builds the same
artifact before adding only its RN callback glue. Node/VM/JavaScriptCore tests do
not prove Hermes, app startup, background execution or release qualification.
Native compilation uses the repository `make verify-native` queue; device/app QA
requires explicit authorization. Promotion and Rust retirement remain gated.
