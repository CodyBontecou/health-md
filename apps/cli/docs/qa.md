# Release QA

Automated checks are necessary but do not replace physical iPhone and Android runs against the
exact Health.md builds advertised by a release.

## CLI change consumers

For command/flag, JSON-output, or MCP-catalog changes, review these consumers before pushing:

| Consumer | Owner / check |
| --- | --- |
| Parser, structured guidance, and errors | [`main.rs`](../crates/healthmd-cli/src/main.rs), CLI guidance tests, [`command-guidance.md`](command-guidance.md) |
| CLI/MCP declarations and profiles | [`registry.rs`](../crates/healthmd-operations/src/registry.rs), [`catalog.rs`](../crates/healthmd-mcp/src/catalog.rs), `python3 scripts/update-mcp-shared-assets.py --check` |
| Credential-free local smoke | [`smoke-cli.py`](../scripts/smoke-cli.py), [`CLI CI`](../../../.github/workflows/cli-ci.yml) |
| Packaged binary and signing probes | [`CLI release`](../../../.github/workflows/cli-release.yml), [`sign-macos-archive.sh`](../scripts/sign-macos-archive.sh) |
| Development, operator, and QA skills | [Repository skills](../../../docs/agents/skills.md) |
| Apple helper vs standalone public docs, mirrors, and locales | [Website source ownership and preflight](../../website/docs-src/README.md) |

Resolve unfamiliar files with `git ls-files` in the active worktree before guessing source paths.

## Synthetic TypeScript host conformance

The migration's optional desktop bootstrap check embeds the fixed TypeScript host closure in a
native test executable. From the repository root, with the preview's dependencies installed,
run it against an existing Node 26.13.0 SDK and libuv SDK on macOS arm64:

```bash
python3 apps/cli/scripts/qualify-typescript-host.py \
  --node-prefix /opt/homebrew/Cellar/node/26.13.0 \
  --libuv-prefix /opt/homebrew/opt/libuv
```

The script uses the shared native-build queue and writes source fingerprints, commands, library
hashes and results to a new ignored `.pi/desktop-host-conformance/run-*` directory. It compares
device-list and offline-catalog bytes with frozen Rust transcripts and tests interpreter arguments
and preload environment variables under both executable names. The native callback returns only
fixed synthetic metadata; it never opens credentials, a device, or a network endpoint.

The synthetic native context retains one typed installation identity and reloads its in-memory
trust provider for every snapshot. Its focused regressions cover revocation, owner mismatch and
store failures before the packaged-host checks run. Reconnect secrets remain native byte vectors;
only redacted metadata crosses into JavaScript. Use `--fixture-case control-names` (or another
successful case in the frozen device corpus) to compile a different immutable native input. This
does not test persisted JSON decoding, native date formatting/sorting, or OS credential storage.

The command also compiles the macOS GET-only credential reader against Security.framework and
runs its fully injected API tests. These check the deployed service/account, explicit user-default
keychain scope, interaction restoration, and native resource cleanup without selecting the real
credential API table. The real credential API table remains disconnected from the host pending
helper framing/supervision, identity-file safety and signed credential qualification.

The raw-record fixture mode connects that reader's injected memory API to the native decoder,
retained context, and the same TypeScript command handler. It additionally requires an existing
simdjson 5.0.6 SDK:

```bash
python3 apps/cli/scripts/qualify-typescript-host.py \
  --node-prefix /opt/homebrew/Cellar/node/26.13.0 \
  --libuv-prefix /opt/homebrew/opt/libuv \
  --simdjson-prefix /opt/homebrew/Cellar/simdjson/5.0.6 \
  --raw-fixture-case valid
```

This mode first checks 124 frozen Rust model outcomes, then compares the selected packaged-host
operation's stdout, stderr and exit status with actual Rust CLI byte expectations. Fixture selection
happens at compile time; credential bytes stay native. Multi-source cases such as
`--raw-fixture-case multi-existing-unicode-order` pass redacted metadata in trust-record order to
the distinct unordered-source port. The portable operation applies pinned Rust 1.88 / Unicode 16
lowercase keys, UTF-8 ordering and stable ties; it does not use ambient locale or normalization.
The existing presorted-source port keeps its contract. Credential mutation, helper framing/
supervision, identity-file safety and real signed-store upgrades remain separate gates. Ordinary
CLI entrypoints still use the incumbent.

Add `--same-image-get` to the raw-mode command to route the synthetic GET through a child
of the same executable. Native child admission precedes Node initialization and stdin reads;
credentials remain native through response decoding and metadata redaction. This also runs the
frozen Rust helper-codec corpus and native process checks. The packaged checks record child
reads separately from parent activity and reject foreign helper callers with stdin held open.
Use `--raw-fixture-case missing --same-image-get` for the missing-record case. To inject a fixed
native GET failure, use `--raw-fixture-case valid --same-image-get --native-get-failure`; its
CLI output is compared with the existing Rust store-unavailable transcript.

Use `--raw-fixture-case valid --same-image-get --helper-timeout` for a compile-time blocking
fixture with a 500 ms parent deadline. Its child records native callback entry before blocking
and performs no credential read. The check requires termination/reaping and the frozen CLI
storage error, with a lower timing bound to reject immediate unrelated failures. A separate
native probe completes another GET after a timeout to check that the serial gate is reusable.
The child-framing probe checks EOF handling, invalid trailing JSON and the 1 MiB request limit
against the immutable Rust corpus. Use `--raw-fixture-case valid --same-image-get
--helper-pre-canceled` for a compile-time pre-canceled native request: the packaged command must
return the frozen storage error with zero child spawns, dispatches and credential reads. This
checks native request admission; interactive CLI/MCP signal handling remains separate.

The manual qualifier also runs the existing-identity file-capability prerequisite tests. They
exercise held descriptors and deterministic path swaps without discovering a user's directory
or changing file contents, modes, identity IDs or credentials. Default-user discovery, missing-identity creation and product startup are still pending. Final identity symlink/nonregular rejection is a deliberate
security difference requiring compatibility review before product activation. Successful
non-UTF-8 directory coverage is reported unrun when the filesystem rejects that fixture.
The [Rust identity corpus](../tests/typescript-host/codec/fixtures/native-identity-rust-v1.json)
retains offset, fractional and leap-second behavior, including an accepted year-zero offset
that serializes to a negative UTC year. Reading an existing identity must preserve its original
bytes; canonical reserialization is not a safe rewrite of every accepted identity.

Add `--existing-identity-case canonical-valid` to `--raw-fixture-case valid --same-image-get`
to read a frozen, task-owned `identity.json` through the native held-file adapter and decoder
before the packaged TypeScript metadata operation. The file is created only by the build driver;
its path and bytes stay native at runtime. Each invocation checks unchanged bytes, inode, mode,
owner and modification time. The manual qualifier runs all 72 Rust identity codec cases and the
26 timestamp-string cases first. Invalid identities must stop before credential GET; valid but
different owner IDs must preserve the frozen trust-binding failure. Fixture choice is compiled
in and never enables default-user directory discovery or real credential access.

The helper operation uses one 10-second deadline starting before its serial gate. Timeout or
cancellation triggers owned-child termination and synchronous reaping; kernel spawn/reap calls
can exceed that wall-clock duration. This synthetic check does not qualify parent-death
containment, concurrent independent child reapers, real credential access, or signed upgrades.

This checks local bootstrap behavior. The dynamic SDK layout, signed credential identity and
upgrades, other desktop targets, MCP serving, and signal/lifecycle behavior remain separate
qualification gates. The installed preview still requires its separately qualified native adapter
before enabling device listing for ordinary use. This optional check adds no portable CI group.

The separate Agent Data catalog qualifier builds a closed native executable from an installed
TypeScript tarball and a fixed synthetic SQLite database/grant. It compares complete MCP stdio
initialize/catalog transcripts against the unchanged Rust CLI, including empty and full grants.
The native adapter supplies unfiltered record scope metadata; TypeScript validates the grant,
filters, aggregates coverage, orders items and serializes the result. Expected catalog output
never enters the adapter. Run each grant separately under the shared native-build queue:

```bash
python3 apps/cli/scripts/qualify-agent-data-catalog-host.py \
  --node-prefix /path/to/node-26.13.0 \
  --libuv-prefix /path/to/libuv \
  --simdjson-prefix /path/to/simdjson-5.0.6 \
  --case steps-only
# Repeat with --case empty and --case full.
```

This private conformance executable accepts only its compiled database and grant, with one
single-page catalog request. It checks unchanged store bytes, metadata and directory contents
after each run. Native counters must show one retained grant read, one database open and two
metadata snapshots (startup plus catalog). It neither activates `serve-data` in the installed
preview nor replaces the incumbent's five tools. Other tools, UI, cursors, `all_pages`, general
stdio lifecycle, arbitrary paths, WAL/concurrent writers, directory/object backings and release
packaging remain separate gates. SQLite metadata shares pages with stored artifact data; absence
of a payload-column query does not prove that SQLite physically read no payload bytes.

The same qualifier accepts `--failure-case` for `grant-invalid-json`, `grant-invalid-typed`,
`database-missing`, `database-not-healthmd`, `database-newer`, and `content-revision-missing`.
These use separately frozen synthetic inputs and compare exact startup stderr, empty stdout
and exit 1 while stdin stays open without sending a frame. Corrupted database inputs are
copied byte-for-byte from the Rust capture; replaying setup SQL with another SQLite version
can change its writer-version header. This six-case check does not qualify every startup
validation order, malformed store or path/race failure.

For the first records profile, use `--records-case steps-only`, `empty`, `full`,
`steps-only-page-532`, `steps-only-page-531`, or `steps-only-page-1` instead of `--case`.
The same installed host reads unfiltered record metadata, then admits payload reads only through
native object capabilities bound to the configured store and snapshot generation. Native code
checks current/indexed byte counts, blob length and CommonCrypto SHA-256 before returning bytes.
TypeScript applies the retained grant and query before fetching, then parses the verified JSON,
applies the source-compatible JSON pointer and emits the exact record/provenance shape.

`--records-failure-case payload-byte-flip`, `indexed-byte-count-plus-one`, and
`missing-json-pointer` compare the actual Rust error transcripts using separately frozen corrupt
copies. Native counters must show an attempted read with zero verified bytes for the two integrity
failures; the pointer failure verifies the original 163 bytes before TS rejects the missing value.
The empty grant performs zero payload reads. These checks never modify the successful fixture.

This profile covers one complete JSON-pointer record, including the exact 532-byte inline item
and record-metadata page-too-small errors at 531 and 1 byte. New records snapshots invalidate
older capabilities; catalog refresh
does not. Overlapping query lifetimes, live revision/WAL consistency, other source profiles, tools, cursors,
all-pages traversal and product activation require their own gates. The incumbent retains those
capabilities throughout coexistence.

The NDJSON/multi-record extension uses `--records-expansion-case`: `all-common-full`,
`all-common-empty`, `snapshot-steps-full`, `snapshot-steps-empty`, `all-lossless-full`, or
`all-lossless-empty`. These compare three JSON records, one NDJSON record, five mixed lossless
records and the empty-grant controls. JSON documents stay cached per query; each selected NDJSON
record repeats native whole-artifact verification, matching the incumbent read/error frontier.

`--records-edge-case` selects the twelve frozen NDJSON controls in
`records-ndjson-edges-rust-v1.json`. The host decompresses the exact original input database,
checks its byte count and hash, and runs the actual request without replaying setup SQL. NDJSON
scanning checks every raw byte line, including unselected lines and LF, against the 2 MiB bound
before parsing the selected line. It preserves invalid unselected UTF-8, last-wins wrapper keys,
`record:null`, missing-target errors and later-oversized-line error precedence. These fixture
checks do not qualify arbitrary live stores or remove the remaining lifecycle/release gates.

The first canonical-value chunk profile uses `--record-read-case full`, `steps-only`, or `empty`.
`--record-read-boundary-case` covers `steps-only-page-2056`, `steps-only-page-2048`, and
`steps-only-absent-id`. It locates and authorizes the record before using the shared verified
source reader. A bounded canonical writer first counts/captures the requested byte window;
only after the source's page/offset checks does a session-owned native CommonCrypto stream hash
the whole canonical value. The five-byte `12345` value has a different digest from its 163-byte
source artifact. Chunk bytes use URL-safe unpadded base64, preserving the public `base64` label.

Add `--hash-binding-probe` to `--record-read-case steps-only` for a separate fixed native binding
probe before the ordinary exact transcript. This checks forged/stale handles, typed-array bounds,
shared/detached buffers, consuming finish/discard and injected finish-unavailable cleanup. The
failure switch exists only in the probe build. It models a native failure retaining live state;
it does not force a real allocator OOM. All unfinished contexts close with the owning host, and
no key, file, algorithm choice or credential authority is added by this hash port.

This first `record_read` host profile admits complete chunks only. Portable code returns the
honest next offset for incomplete chunks; native signed cursors and all-pages traversal remain
required before those requests are admitted by the packaged profile. Native hash counters must
show exactly five canonical bytes for success, zero hash work after the 2048-byte page rejection,
and zero payload/hash work for denied or missing records.

Whole-artifact qualification uses `--artifacts-case full|steps-only|empty` and the five
`--artifacts-bulk-case` controls. Full listing exposes the five stored artifact headers only
when the retained grant explicitly permits bulk download and all scopes/detail levels are
unrestricted. A separately captured otherwise-identical bulk-false grant lists no artifacts.
There is no `download_allowed` field. Artifact reads use the existing opaque verified-byte
capability and indexed artifact SHA, without canonical-value hashing.

`--artifact-boundary-case` covers complete 163-byte reads at page size 2268, the 2048-byte
rejection, missing IDs, bulk denial and a corrupt-body copy. Unlike `record_read`, the artifact
page-size check precedes payload verification: the corrupt copy with a 2048-byte page returns
page-too-small without attempting a body read. Bulk denial precedes ID lookup.

`--artifact-metadata-case` covers negative counts/schema versions, exact signed-64 maxima,
unknown format/detail values and schema position order. These derived reader controls preserve
the incumbent's normalizations: negative counts become zero, negative schema versions become
null, unknown physical format becomes JSON, and unknown detail levels are omitted. The native
adapter supplies raw signed decimal strings and ordered schema/detail rows to TS. Existing
record metadata DTOs remain unchanged. These controls do not qualify import/revision updates,
live stores, signed pagination, other operating systems or ordinary product activation.

### Offline desktop preview archives

The [preview packager](../scripts/package-typescript-preview.py) assembles both preview commands
with the pinned Node runtime and its license. Build the private package with `npm pack` in
`packages/healthmd-typescript` and use its exact SHA-256. Get the corresponding runtime archive from
the [Node.js download archive](https://nodejs.org/en/download/archive/v26.13.0) and verify the release's
signed checksums before use.

```bash
preview_sha256=$(shasum -a 256 healthmd-typescript-preview-0.0.1.tgz | cut -d ' ' -f 1)
python3 apps/cli/scripts/package-typescript-preview.py \
  --target aarch64-apple-darwin \
  --node-archive node-v26.13.0-darwin-arm64.tar.gz \
  --preview-archive healthmd-typescript-preview-0.0.1.tgz \
  --preview-sha256 "$preview_sha256" \
  --output healthmd-preview-aarch64-apple-darwin.tar.gz
```

Use a `.zip` output for Windows and `.tar.gz` for macOS and Linux. Each archive includes both
preview launchers, their runtime and an inventory of exact file hashes. Verify the archive on
any desktop host against the exact Node and npm inputs before extracting or launching it.

```bash
python3 apps/cli/scripts/install-typescript-preview.py verify "$candidate_archive" \
  --target "$target" --sha256 "$candidate_sha256" --node-archive "$node_archive" \
  --preview-archive "$preview_archive" --preview-sha256 "$preview_sha256"
```

For the native Windows x64 preview, build the shared console launcher from the repository root.

```bash
zig cc -target x86_64-windows-gnu -Os -g0 -Wall -Wextra -Werror \
  apps/cli/native/windows-preview-launcher.c -o windows-preview-launcher.exe
```

Pass `--windows-launcher` and `--windows-launcher-sha256` to both packaging and verification.
The resulting ZIP uses the same executable at both role paths under `bin/` and requires
Windows 10 or later.

To include the stable dispatcher used by installed command paths, build the installed variant.

```bash
zig cc -target x86_64-windows-gnu -Os -g0 -Wall -Wextra -Werror \
  -DHEALTHMD_PREVIEW_INSTALLED apps/cli/native/windows-preview-launcher.c \
  -o windows-preview-dispatcher.exe
```

Pass `--windows-dispatcher` and `--windows-dispatcher-sha256` to package and verify it under
`install/dispatcher.exe`. The installed variant reads one exact archive SHA-256 from `current`
and selects its bundled runtime and entry point from the corresponding `versions/` directory.

After verification, run the launcher check on a matching desktop host. Supply the SHA-256 of
the frozen native `mcp schema --data` output as the schema reference.

```bash
python3 apps/cli/scripts/qualify-typescript-preview-launchers.py "$candidate_archive" \
  --target "$target" --sha256 "$candidate_sha256" --schema-sha256 "$schema_sha256"
```

For Windows, pass the pinned launcher and dispatcher inputs used to assemble the archive.
When the archive includes a protected helper, also pass its exact executable and digest using
`--windows-oauth-launcher` and `--windows-oauth-launcher-sha256` for OAuth or
`--windows-export-launcher` and `--windows-export-launcher-sha256` for export replay.
The launcher probe verifies these helpers as archive members and exercises the two public preview launchers.
When a dispatcher is present, the probe exercises both unchanged command paths over a synthetic
slot switch, an invalid selector, and rollback. Run with `--windows-console` in
an attached test console to exercise Ctrl-Break in the probe's own process group. The check
compares exact preview versions and the schema, and exercises redirected streams, Unicode
arguments, exit status and forced termination in a separate synthetic fixture. Exercise Ctrl-C
in an isolated Windows console as part of Windows qualification.
Signing, installer upgrades and credential continuity are release qualification gates.

The GNU/Linux bundles require the matching glibc loader and system libraries, including
`libatomic.so.1` and `libstdc++.so.6`. Both pinned Linux executables reference symbols through
`GLIBC_2.28`, `GLIBCXX_3.4.21`, and `CXXABI_1.3.11`. Use `readelf --program-headers
--dynamic --version-info runtime/node` to confirm the requirements of the exact archived binary.
On macOS, also run `codesign --verify --strict runtime/node` in an environment that can resolve
system trust. This checks the bundled Node signature. Qualification of the Health.md installer
and its upgrade path is a separate release check.

For a local macOS or Linux upgrade rehearsal, use the
[preview installer](../scripts/install-typescript-preview.py) with an unused prefix whose parent
directory you own. Install two verified archives at that prefix using each archive's recorded
SHA-256. The two paths under `bin/` stay fixed throughout the switch.

```bash
python3 apps/cli/scripts/install-typescript-preview.py --prefix "$preview_prefix" \
  install "$candidate_archive" --sha256 "$candidate_sha256" \
  --if-current-sha256 "$previously_installed_sha256"
python3 apps/cli/scripts/install-typescript-preview.py --prefix "$preview_prefix" \
  activate --sha256 "$previously_installed_sha256" --manifest-sha256 "$previous_manifest_sha256" \
  --if-current-sha256 "$candidate_sha256"
```

Record `manifest_sha256` from `verify` alongside each archive SHA-256. The installer
requires both digests for `activate` on every platform. It checks that the retained
manifest matches the verified archive and verifies its files before changing the active
slot. Both archive versions remain available for subsequent rehearsals.
The installer checks newly written files in staging before it publishes an installation
or a retained slot. A staging failure leaves the archive available for a clean retry.
Omit `--if-current-sha256` for the first install. On upgrade or rollback, use the
digest of the archive you expect to be active. A stale digest leaves the active
selection and retained slots untouched.

On macOS or GNU/Linux, [run the upgrade qualification script](../scripts/qualify-typescript-preview-upgrade.py)
with Python 3.11 or later and the frozen Agent Data catalog stdout. It allocates a disposable
prefix, checks both installed roles, and verifies that only one of two concurrent
installs can advance the same active archive. It also checks that an obsolete
rollback request leaves the newer archive selected.
With `--interruptions` on macOS and GNU/Linux, it terminates the installer during first-install
and upgrade staging, then checks the rename-to-sync boundary during first installation,
candidate slot publication, and rollback. Partial staging stays outside the retained slot
inventory. The rehearsal checks both launchers whenever an active slot exists and retries
against the observed active digest. On Windows the process stops occur before candidate
selection and after rollback selection.

```bash
python3 apps/cli/scripts/qualify-typescript-preview-upgrade.py \
  --old "$previous_archive" "$previous_sha256" "$previous_manifest_sha256" \
  --candidate "$candidate_archive" "$candidate_sha256" "$candidate_manifest_sha256" \
  --catalog "$frozen_catalog_stdout"
```

On Windows x64, use an unused prefix with an existing private parent on a local NTFS drive.
Use two verified native Windows archives carrying the same installed dispatcher. Install
each with its own archive and extracted-launcher pins and the shared dispatcher pin.

```powershell
python apps/cli/scripts/install-typescript-preview.py --prefix "$previewPrefix" `
  install "$candidateArchive" --sha256 "$candidateSha256" `
  --if-current-sha256 "$previousArchiveSha256" `
  --windows-launcher "$launcher" --windows-launcher-sha256 "$launcherSha256" `
  --windows-dispatcher "$dispatcher" --windows-dispatcher-sha256 "$dispatcherSha256"
python apps/cli/scripts/install-typescript-preview.py --prefix "$previewPrefix" `
  activate --sha256 "$previousArchiveSha256" --manifest-sha256 "$previousManifestSha256" `
  --if-current-sha256 "$candidateSha256" `
  --windows-dispatcher-sha256 "$dispatcherSha256"
```

The two installed `.exe` paths stay fixed as the installer selects a verified retained slot.
Run the same upgrade qualification on Windows with the verified pins for both archives and
their launchers. Use a private NTFS scratch parent. The harness creates and removes its own
prefix under that parent and runs both installed executables there.

```powershell
python apps/cli/scripts/qualify-typescript-preview-upgrade.py `
  --old "$previousArchive" "$previousArchiveSha256" "$previousManifestSha256" `
  --candidate "$candidateArchive" "$candidateSha256" "$candidateManifestSha256" `
  --catalog "$frozenCatalogStdout" --windows-scratch-parent "$privateNtfsDirectory" `
  --old-windows-launcher "$previousLauncher" "$previousLauncherSha256" `
  --candidate-windows-launcher "$launcher" "$launcherSha256" `
  --windows-dispatcher "$dispatcher" "$dispatcherSha256"
```

For archives that include private launchers, provide the matching launcher path and
SHA-256 for each archive. Use `--old-windows-oauth-launcher` or
`--candidate-windows-oauth-launcher` for OAuth and `--old-windows-export-launcher`
or `--candidate-windows-export-launcher` for export.

Record Windows execution, concurrent activation, and interruption results before signing.

## Automated gate

The shared smoke harness requires Python 3.11+ and builds only this CLI workspace. Its default
**hermetic discovery smoke** uses temporary file/Codex state and credential-free operations: help,
schemas, setup without pairing, MCP initialization, catalogs/resources, static capabilities, and
read-only rejection of hidden tools. Both stdio profiles and the compatibility launcher are checked
against the generated operation catalog. It does not call `direct devices` or `healthmd_doctor`,
open native credentials, pair, or contact a device. A pass is not native credential qualification.

Local smoke does not include native-store/device-list or MCP doctor probes and needs no disposable
macOS account, Keychain setup, or administrator intervention. Native credential smoke coverage
belongs to the automated signed-candidate probes in
[`sign-macos-archive.sh`](../scripts/sign-macos-archive.sh) and the
[Windows release workflow](../../../.github/workflows/cli-release.yml). Those release checks remain
required; hermetic smoke and Rust tests with injected credential stores do not replace them.

```bash
python3 scripts/smoke-cli.py
```

The smoke result reports only hermetic coverage, and `--runner` must match the actual host.

Run the independently locked shared-core workspace first:

```bash
cd packages/healthmd-core-rust
cargo fmt --all --check
cargo test --workspace --all-features --locked
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
rustup run 1.85.0 cargo check --workspace --all-features --locked
cargo test -p healthmd-protocol --test swift_v1_vectors --locked
cargo test -p healthmd-protocol --test kotlin_v2_vectors --locked
cargo test -p healthmd-protocol --test swift_v3_query_vectors --locked
```

From the repository root, verify both host UniFFI binding generators, then run the CLI workspace:

```bash
make check-core-bindings
cd apps/cli
cargo fmt --all --check
cargo test --workspace --locked                    # shipped local-first feature set
cargo test --workspace --all-features --locked     # experimental remote profiles
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
rustup run 1.85.0 cargo check --workspace --locked
rustup run 1.85.0 cargo check --workspace --all-features --locked
rustup run 1.85.0 cargo check -p healthmd-cli --all-targets \
  --no-default-features --features streamable-http --locked
python3 -m unittest \
  scripts/test_verify_release.py \
  scripts/test_qualify_exact_ci.py \
  scripts/test_watch_cli_release.py
python3 scripts/verify-release.py
python3 -m unittest scripts/test_smoke_cli.py
python3 scripts/smoke-cli.py
dist plan --allow-dirty
```

Do not run either workspace's Cargo command from the other directory or combine their lockfiles. CI must pass on macOS, Ubuntu, and Windows. The Android repository must also pass
`:direct-protocol:test`, `:app:testPlayDebugUnitTest`, and `:app:assemblePlayDebug`.
Validate F-Droid separately with `:app:testFdroidDebugUnitTest` and `:app:assembleFdroidDebug`. Run the ignored
Rust/Kotlin live gate to verify real pairing, negotiation, status, binary artifact transfer, final
acknowledgement, and completion. Also run `:app:connectedPlayDebugAndroidTest` and
`:app:connectedFdroidDebugAndroidTest` for hermetic Direct CLI Compose coverage. The opt-in real-app UI/transport gate is:

```bash
ANDROID_SERIAL=2C061FDH200CJN \
HEALTHMD_ANDROID_E2E_HOST=<reachable-computer-address> \
  apps/android/scripts/run-direct-cli-ui-e2e.sh
```

It uses the isolated `com.healthmd.android.e2e` app and concurrently runs the ignored Rust listener
`accepts_android_ui_pair_reconnect_disconnect_status_and_repair`; it verifies the foreground
notification Disconnect action, requests status only, and retains no health payload. Verify the
release archive's checksum and assert that it contains both `healthmd` and
`healthmd-mcp` (`.exe` on Windows). Run `healthmd --version`, `healthmd --help`,
`healthmd setup codex --help`, `healthmd query --help`, `healthmd mcp serve --help`,
`healthmd mcp serve-read-only --help`, and `healthmd mcp schema healthmd_sleep_sessions`. Also run
`healthmd export`, `healthmd extract`, `healthmd query`,
`healthmd query healthmd_sleep_sessions`, `healthmd resume`, `healthmd cancel`, `healthmd direct`,
`healthmd direct unpair`, `healthmd direct reset-trust`, `healthmd mcp`, and `healthmd setup` without
execution arguments while stdout is captured. Each must exit zero with one
`healthmd.cli_guidance/1` JSON document, `status: guidance`, and `request_sent: false`, without
opening credentials, starting a listener, mutating trust, or contacting a device. Repeat every
command with `--human` and require readable headings, examples or next steps, and no leading JSON
object syntax. Repeat representative commands with `--json` and require byte-equivalent JSON fields.
Invalid flags and invalid typed JSON must exit nonzero with one privacy-safe `healthmd.cli_error/1`
document when captured and readable recovery text with `--human`; rejected values and Clap's escaped
multiline rendering must be absent in both modes. Exercise the wake-window fake-peer cases for
unreachable source, authenticated `app_active: false`, late success, expiry, cancellation, and
`--wake-timeout 0`. Require the expiry error to remain `direct_source_unavailable` with only the
additive `wake_window_seconds`, and verify MCP progress-token calls emit bounded health-free
`notifications/progress` before the final response. `healthmd cancel` persists its durable marker
before the wake wait, so wake expiry or local interruption there reports `direct_cancellation_pending`
(the truthful pending state) rather than a terminal cancellation. Feed the
same bounded stdio initialize/tools calls to both serve modes: the complete mode must match the
authoritative `healthmd mcp schema` catalog, while read-only mode contains only approved readiness,
catalog, and query tools with `readOnlyHint`, no pairing resource, and no pairing/export-job/artifact
operations. The shared smoke harness derives the omitted names from the catalog and requires
`Unknown tool` for every one before command dispatch. Confirm that neither stdio mode starts an MCP HTTP listener, that the
default release rejects `mcp serve-http`, and that every build rejects the removed
`mcp serve-hosted` command. Separately run
source builds with `cargo run --features streamable-http -- mcp serve-http --help` and
`cargo run --features oauth-resource-server -- mcp serve-http --help`, `healthmd-mcp --version`,
generated-registry freshness, CLI↔MCP canonical query parity, same-binary and compatibility-launcher
MCP initialize/tools/resources handshakes with expanded nested schemas and examples, an isolated
idempotent Codex
configuration test, and the automated signed-candidate native credential probes. For Streamable HTTP, require
loopback binding (including OAuth mode), nonempty Host policy, fail-closed browser Origin policy,
rejection of every non-loopback Host or Origin when OAuth is absent, 2 MiB MCP framing, exact
protocol negotiation, and cancellation. Exercise protected-resource
metadata, missing/invalid/expired/wrong-issuer/wrong-audience/wrong-owner/unscoped tokens, bounded
no-redirect JWKS fetch, unknown-key refresh throttling, scope and session-owner isolation, removal of
the verified Authorization header, and exclusion of all mutation tools. A remote lab must terminate
TLS in a co-resident proxy that forwards only to loopback; never bind the Rust server publicly.
Verify that the HTTP relay has no synchronization routes, health-data storage directory, retention
job, account-data API, or query fallback when the paired foreground iPhone is unavailable. Audit the
proxy, OAuth service, and process logs to ensure they do not retain MCP arguments or health results.
Record the exact candidate in the [health-free release evidence template](release-evidence-template.md).

## Native credential blockers

For migration qualification, start with the previous released archive and the candidate archive
for the same target. Use independently verified SHA-256 pins from their release evidence.

```bash
python3 apps/cli/scripts/prepare-signed-credential-upgrade.py --target "$target" \
  --old "$previous_archive" "$previous_sha256" \
  --candidate "$candidate_archive" "$candidate_sha256"
```

The offline preflight checks the image format and CPU architecture of both executables against
the selected target and records the exact archive and executable digests. The native rehearsal
switches both executables at stable sibling paths. At each stage, including the empty-credential
controls, it starts the exact `healthmd-mcp` companion, completes initialization, and checks its
discovery catalog. The separate `healthmd direct devices` probe exercises credential continuity.

To run the macOS rehearsal, sign in to an authorized disposable account on the matching architecture with a dedicated,
unlocked default Keychain and an unused Direct CLI credential slot. Add
`--macos-disposable-account "$disposable_username" "$absolute_default_keychain"` to the same
command. The rehearsal verifies both packages' Developer ID identities before it accesses the
Keychain. It seeds one synthetic credential with the predecessor's ACL, runs the previous,
candidate, and restored previous CLI at the same executable path, then removes the fixture and
checks that the slot is empty. If the guest is interrupted, discard it before retrying. Record
installer and Gatekeeper qualification separately from this executable-level rehearsal.

On Windows x64, run the same command from an authorized disposable, non-elevated Windows account
using 64-bit Python. Add `--windows-disposable-sid "$disposable_user_sid"`. The committed Windows
publisher identity must be qualified before the rehearsal can run. It verifies the timestamped
embedded Authenticode signatures of both packages, checks that the Credential Manager target is
empty, then uses a synthetic credential scoped to the current logon session for the same old,
candidate, and restored-old sequence. Sign out of the disposable account after an interrupted run.

On GNU/Linux, use an authorized disposable account on the matching architecture with a private
D-Bus socket and an unlocked Secret Service default collection. Install Cosign, `gdbus`,
`secret-tool`, and `libkeyutils` in the guest. Add these options to the archive preflight command:

```bash
--linux-disposable-session "$disposable_uid" "$private_bus_socket" \
--linux-old-release "$previous_version" "$previous_sha256_sum" "$previous_sigstore_bundle" \
--linux-candidate-release "$candidate_version" "$candidate_sha256_sum" "$candidate_sigstore_bundle"
```

Both versioned release signatures must bind the supplied archive hashes. Each seeded read evicts
the fixture's kernel cache key, so the previous, candidate, and restored CLI must read the secret
from Secret Service. The rehearsal verifies the fixture is absent after cleanup. Discard the
disposable account after an interrupted run.

`HEALTHMD_CLI_DATA_DIR` isolates file state, not the operating system's credential namespace.
An ad-hoc-signed macOS debug binary may receive prompt-free `direct_storage_unavailable` when
existing Keychain trust does not authorize its rebuilt executable identity, or when Keychain is
locked/unavailable. The native helper deliberately disables interactive authorization to avoid
unattended hangs. Default hermetic smoke avoids that boundary entirely; it does not turn a storage
failure into a pass. For everyday CLI access, use the matching stable signed identity and repair
access only through the supported credential-store workflow; preserve existing trust. This is not
a local smoke-test prerequisite.
Do not delete credentials, allow plaintext storage, fake the runner platform, or weaken the
automated signed-release credential checks to obtain a green result. Record a native-credential blocker
separately from passing schema/catalog, Python, and Rust fixture checks. Physical pairing and
health-data QA remain separate authorized work.

## Physical iPhone gate

Use a disposable destination and test account/data policy appropriate for sensitive health data.
Never attach raw output to an issue or CI log.

1. Pair on LAN by scanning the universal QR and by manually entering its shared 20-digit code; reject a wrong code, malformed or noncanonical QR payloads, and an untrusted peer. Verify that opening the same custom URL outside the in-app scanner never starts pairing, and that camera denial preserves manual entry. Separately verify a six-digit selector-1 legacy pairing fixture.
2. Reconnect without a code, list/select multiple devices, unpair both sides, and explicitly test
   `reset-trust --confirm` only with disposable trust.
3. Repeat status and a raw export through a Tailscale IPv4 address.
4. Exercise protected-data unavailable, app backgrounding, local-network denial, timeout, and
   reconnect behavior. With Health.md suspended, start a query using the default wake window, open
   the app before 120 seconds, and require that the original command completes without a re-run.
   Repeat with `--wake-timeout 0`, expiry, and Ctrl-C; local interruption must not report or persist
   phone-side cancellation. Wake enrollment is reported truthfully per selected device: without
   enrolled wake material, status reports wait-only wake with enrollment `unavailable` and sends no
   push; when the paired phone has enrolled (opt-in setting + worker registration), the same status
   reports `available`/`enrolled` and a locked-phone wait delivers the tap-to-continue notification.
5. Verify silent channel death self-heals without a manual in-app disconnect: keep Health.md
   foreground and connected, put the Mac to sleep (or toggle airplane mode on the phone) for at
   least 30 seconds, then run `healthmd status` on the Mac after waking it. The iPhone must
   redial on its own within roughly 20 seconds of its heartbeat/reconnect window (no toggle of
   Direct CLI Access, no QR re-scan), and the command must succeed. Repeat once over Tailscale.
6. Export one day, seven days, complete-empty data, warning-only data, and an honest partial result.
7. Run summary and lossless extraction with category, metric, object, and JSON Pointer selectors;
   confirm partial extraction emits no retained values without `--allow-partial`.
8. Interrupt during a multi-partition raw job, inspect `status --job`, resume, compare the final
   digest/result, and test explicit cancellation plus cancellation-pending delivery.
9. On macOS and Linux, test overwrite, append, both Markdown merge modes, nested directories,
   duplicate/case/Unicode-alias paths, symlink ancestors/files, destination mutation, low disk, and
   interruption between destination commit and final confirmation. With synthetic scoped daily-note
   patches, preserve a larger personal journal and multiline YAML across staging, restart, and
   receipt recovery. Pre-scoped receiver journals containing any personal-note commit plan must
   fail before writing, whether the plan is ready or committed; legacy append plans must upgrade
   without changing their staged bytes. Older CLIs must reject the new journal version. With the
   scoped-note extension configured, interrupt after a missing-note skip, create that note as its
   owner, and resume: the note stays untouched, its skip remains durable, and written-file counts
   exclude it. An all-skipped observed job has an empty history artifact list; MCP skip paths are
   bounded with an honest full count. Changed/missing negotiation, invalid/orphaned skip IDs, and
   overlapping skip/install plans must reject before destination writes.
10. On Windows, verify status/raw/extract/resume/cancel plus protocol-v1 generated-file export into
   an existing NTFS destination, including drive-root and UNC-path validation where available.
11. Run `healthmd setup codex` and verify first-pair, idempotent rerun, safe preservation of existing
    Codex settings, explicit multi-iPhone selection, export approval policy, and that the generated
    command uses the same `healthmd` executable with `mcp serve`. Then test status, metric catalog,
    metric chart, sleep, workouts, comparison, coverage, evidence, explicit raw query, multipage
    traversal, and identical `healthmd query` canonical payloads for the same arguments; then test
    generated-file export, status/resume/cancel, MCP cancellation, interactive-App
    structured content, and PNG fallback. Confirm the `healthmd-mcp` compatibility launcher execs
    the sibling `healthmd` on Unix and, on Windows, serves in-process while successfully supervising
    its own same-file helper against the fixed Credential Manager service/account. Repeat on macOS,
    Linux, and Windows without Health.md for Mac installed.
12. Confirm stdout contains only the selected human, JSON, or exact artifact result stream; stderr contains no health
    payload, and private state/output permissions are appropriate on each platform.

### Wake-window command matrix (RFC-0005 P1)

Run each against one paired iPhone with Direct CLI Access enabled; keep the outer `timeout` above
wake plus the operation bound. Expect the identical in-flight command to complete after the app is
opened — never accept a re-run as success.

```bash
# unreachable/locked phone, default window: command holds, then completes when Health.md opens
NO_COLOR=1 TERM=dumb timeout 300 healthmd query healthmd_sleep_sessions \
  --arguments '{"dates":{"type":"all_available"}}' </dev/null

# fail-fast and custom window
NO_COLOR=1 TERM=dumb timeout 60 healthmd export --yesterday --raw --wake-timeout 0 \
  --output /tmp/healthmd-raw.json </dev/null
NO_COLOR=1 TERM=dumb timeout 200 healthmd extract --category Sleep --yesterday \
  --wake-timeout 60 --output /tmp/healthmd-sleep.json </dev/null

# expiry keeps the public error plus the additive window field
NO_COLOR=1 TERM=dumb timeout 200 healthmd status </dev/null   # wake_window.enrollment reflects this device's stored wake credential
```

- Expiry of query/export/extract/resume must print `direct_source_unavailable` with
  `wake_window_seconds`; `healthmd cancel` expiry must print `direct_cancellation_pending`
  (its durable marker is already persisted) and deliver on the next reconnect.
- Ctrl-C mid-wait exits promptly and never persists or reports phone-side cancellation;
  `healthmd status --job <id>` still shows the true durable state afterwards.
- MCP progress: run `healthmd mcp serve` and issue a `tools/call` whose `params._meta.progressToken`
  is set (for example `"wake-1"`); while the phone is closed, expect health-free
  `notifications/progress` at wait start and roughly every 10 seconds, then a
  `notifications/cancelled`-free prompt return after sending `notifications/cancelled` for that id.

## Physical Android gate

Use a disposable destination and a device with test health data. Never attach raw output to an issue
or CI log.

1. Pair from **Settings → Direct CLI** over LAN by scanning the universal selector-3 QR and by entering the same shared 20-digit code manually. Verify malformed, wrong-origin, public-host, duplicate-field, percent-encoded, and six-digit QR rejection; wrong-code rejection; reconnect; forget; and re-pair. Against an old CLI that explicitly rejects selector 3, verify selector-2 fallback; verify transport failure and coroutine cancellation never trigger that downgrade. The isolated live E2E script covers pairing/reconnect/fallback/scanner-open/rotation on both Play and F-Droid flavors; the runtime camera-denial dialogs and a camera scan of a malformed physical QR remain manual steps because the system dialog is not automatable under instrumentation.
2. Run `status`, Health Connect raw JSON and NDJSON, and generated Markdown/JSON/CSV/Bases exports.
3. Repeat through Tailscale and with a non-default listener port. Exercise camera denial, permanent denial, no-camera fallback, rotation, and immediate pairing after a valid scan in both Play and F-Droid builds.
4. Verify one explicit provider per raw request, unsupported-provider rejection, selected/all scope,
   permission-required, historical access, device-before-first-unlock, no-data, partial, and quota
   behavior. Stop the direct session, start a CLI export with the default wake window, reopen the
   Direct CLI screen before expiry, and require the same request to continue. Repeat disabled,
   expired, and locally cancelled waits. P1 sends no FCM notification.
5. Interrupt before the first partition, mid-partition, after a partition acknowledgement, during
   destination commit, and after final acknowledgement. Resume and compare exact artifact digests.
6. Kill and restart the app during preparation and verify a non-transactional raw job returns
   `spool_missing_restart_required` instead of regenerating under the accepted job ID.
7. Exercise Disconnect, CLI cancellation, notification actions, service timeout, low storage, and
   seven-day cleanup.
8. On macOS, Linux, and Windows, test generated-file traversal/symlink/collision defenses, all write
   modes, nested directories, destination replacement, and idempotent commit recovery. Repeat the
   scoped daily-note journal preservation and receiver-version recovery cases from the iPhone
   checklist using Android-sleep-v6 patches and protocol-v2 transfers.
9. Confirm Android Keystore invalidation fails closed and requires pairing again; inspect backup
   output to ensure direct credentials and health spools are absent.
10. Confirm logs, notifications, CLI JSON errors, and diagnostics contain no health values, raw
    provider payloads, credentials, or desktop paths.

Record the mobile app version/build, source platform, CLI version, source commits, OS versions,
architecture, network path, commands, job IDs, statuses, and artifact digests. Record counts and
diagnostics only—never health values.
