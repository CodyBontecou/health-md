# TypeScript coexistence boundary

This preview implements exact-authority registry snapshots and offline LocalDirect
MCP schema discovery, including the separate Agent Data declarations. Rust/native
products remain authoritative. No export profile, persisted engine pin, credential
owner, protocol version or public artifact changes.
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

The migration codec differential tests also require the source-matched core oracle:

```sh
cd packages/healthmd-core-rust
cargo build -p healthmd-core --example migration_daily_shadow_oracle --example migration_unicode_oracle --locked --offline
```

The private `createAndroidFrozenDailyShadowSession` candidate composes its own SDK
semantic result with the Android frozen-v4 renderer. Its admitted slice is one day,
local overwrite, with Markdown, Bases, JSON and CSV. Bounded native SHA-256 and
in-memory spool capabilities are injected; it receives no destination, credential,
health SDK or persisted job authority. The independent `dist/daily-shadow-host.js`
bundle exposes `HealthMdDailyShadowHost.create(ports)` and the closed chunked
`HealthMdDailyShadowHost.createControl(ports)`, while preserving the registry
bundle separately. Exact artifact bytes and lifecycle failures are tested against
unchanged Kotlin captures and Rust oracle results. Restricted VM tests qualify
portable execution only. Android packages a separate headless RN host with native
SHA-256 and bounded in-memory storage, per-exchange callback ownership and strict
response framing. This host has no production export selection or destination.
Native compilation and synthetic runtime qualification are separate gates; a VM
pass does not qualify Hermes lifecycle, mixed-host startup or memory behavior.

These shadow modules do not switch export authority.
`npm test` runs their live Rust comparisons. The portable CI group explicitly uses
`HEALTHMD_ENCODING_FROZEN_ONLY=1`, `HEALTHMD_SEMANTIC_FROZEN_ONLY=1` and
`HEALTHMD_RENDERER_FROZEN_ONLY=1` for immutable
byte vectors, actual Kotlin capture inputs, grammar, UTF-8, integers and bounded
chunks. Live subprocess comparisons are visibly skipped in that group.
Full Unicode scalar and cross-string qualification is explicit:

```sh
HEALTHMD_FULL_UNICODE_DIGEST=1 HEALTHMD_UNICODE_ORACLE=../healthmd-core-rust/target/debug/examples/migration_unicode_oracle npm test
```

`npm test` builds, packs and installs the preview in an isolated temporary prefix,
then compares stdout, stderr and exit status for the direct catalog, all 21 named
tools and the unknown-tool error, plus nine immutable Agent Data transcript cases
(the catalog, five tools, unknown tool and both cross-profile denials). Run
`healthmd-js-preview --json mcp schema [--data] [tool]` from the installed package.
`healthmd-js-preview --version` reports the installed preview package version.
`healthmd-mcp-js-preview --help` shows the compatibility launcher's option grammar.
The preview launcher normalizes the same device, port, and timeout arguments as
`healthmd-mcp` and forwards them to the preview CLI's MCP entry point. Standalone
MCP serving, pairing, Agent Data grants, record access, and stateful commands still
use the incumbent native executable during qualification.

The portable operation `executeRegistryRequest` accepts one bounded JSON string
with `profile_id`, `registry_version` and `registry_sha256`. It returns exact compact
JSON. Unsupported authorities reject without fallback. Its generated inventory is
private, digest-checked at build time, and accepts no external registry data.
`dist/registry-host.js` exposes the same operation as
`HealthMdRegistryHost.execute(requestJSON)` without imports or runtime downloads.

Registry ownership remains in `healthmd-core-rust`; `npm run generate` mechanically
embeds the four retained inventories, incumbent direct catalog and the separate
`inputs/data-catalog-v1.json`. The latter is mechanically captured from production
Rust schema discovery, with source and dependency pins. To verify it independently
after building the source-matched incumbent, run:

```sh
node scripts/verify-data-catalog-input.mjs
```

This check reconstructs the input in memory from Rust output, compares exact bytes,
and leaves the input and test expectations unchanged. The immutable nine-case
transcript is used only by tests. Intentional authority changes require contract
review before updating generator pins.
`tests/fixtures/registry-oracle-v1.json` freezes independent Rust outputs as byte
lengths and SHA-256 digests at the recorded baseline. Never regenerate expectations
using TypeScript. `check:oracle` also compares exact strings to the live incumbent.

The Apple packaging script copies the generated offline artifact and immutable
oracle into the native package and checks for drift. Android builds the same
artifact before adding only its RN callback glue. Node/VM/JavaScriptCore tests do
not prove Hermes, app startup, background execution or release qualification.
Native compilation uses the repository `make verify-native` queue; device/app QA
requires explicit authorization. Promotion and Rust retirement remain gated.
