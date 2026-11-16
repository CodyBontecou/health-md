# RFC-0007: Replace the Rust logical layer with TypeScript and React Native

Status: accepted for incremental implementation, authorized 2026-11-16. Audited
against `6bd3d9fde0d2a5bcd576e24f8264d2258ba0ab3f`. Product promotion,
runtime qualification and Rust retirement remain gated by the checkpoints below.

This decision supersedes the Rust/UniFFI implementation-language choice in
[ADR-0001](adr-0001-shared-rust-uniffi-core.md) for individually qualified replacement
operations. It retains that decision's native authority, bounded interfaces,
immutable public contracts, historical profiles and rollback requirements. Existing
Rust/native implementations remain authoritative until each slice qualifies. Host
and dependency choices require feasibility evidence; this acceptance does not
change a public contract or approve a release.
The executable task graph and agent prompts belong in the issue tracker or ignored
`.pi/rn-migration/`, rather than becoming a second maintained architecture document.

## Recommendation and scope

Replace first-party Rust domain logic with runtime-independent TypeScript packages.
Run those packages in an incrementally embedded React Native runtime on iOS and
Android, and in Node on desktop CLI/MCP. Keep native platform adapters for health
capture, permissions, secure storage, background scheduling, transport primitives,
and safe destination commits. React Native supplies mobile execution and, where
chosen, shared UI; it is not the portable runtime for the CLI, website, watches,
widgets, or every Apple extension.

Treat this as two connected programs: shared mobile semantics/rendering, and the
standalone CLI/MCP/client rewrite. Both must finish before claiming Rust removal.
Moving mobile UI to React Native alone leaves substantial Rust in production.
Conversely, replacing UniFFI with a JavaScript wrapper around Rust does not achieve
the requested language transition.

The recommended endpoint is no first-party production Rust source or required
Cargo/UniFFI toolchain. Third-party transitive native dependencies need a separate
inventory: React Native itself uses native implementation languages, and a zero-Rust
dependency supply chain is a stronger requirement than replacing this repository's
Rust logic. Do not promise that stronger property without auditing distributions.

Preserve existing products, IDs, entitlements, native projects, settings, jobs,
credentials, export bytes and protocol versions. Do not combine the transition
with public schema convergence, metric redesign, app identifier changes, a full
UI redesign, or a repository-wide build framework migration. New UI sharing can
follow domain integration in bounded vertical slices.

## Audit: the actual replacement surface

Source links below identify implementation owners, not proof that runtime or release
behavior has been exercised. Historical milestone documents describe intent; current
source and fixtures determine which paths require replacement.

| Surface | Current evidence | Migration consequence |
| --- | --- | --- |
| Pure shared core | [core module/API versions](../../packages/healthmd-core-rust/crates/healthmd-core/src/lib.rs), [semantic implementation](../../packages/healthmd-core-rust/crates/healthmd-core/src/semantic.rs), [render implementation](../../packages/healthmd-core-rust/crates/healthmd-core/src/render/mod.rs) | Port validation, reduction, sleep/date authority, rollups, exact rendering, merge, path policy and bounded sessions; copying a registry is insufficient. |
| Registry ownership | [registry implementation](../../packages/healthmd-core-rust/crates/healthmd-core/src/registry.rs), [contract manifest](../../packages/contracts/manifest.json) | Multiple independently pinned registry revisions and historical hashes must survive. Move authoritative JSON and generators only after a separate consumer-path inventory. |
| Native FFI | [UniFFI crate](../../packages/healthmd-core-rust/crates/healthmd-core-uniffi/src/lib.rs), [Apple package](../../apps/apple/Packages/HealthMdCoreRust/Package.swift), [Android module](../../apps/android/healthmd-core/build.gradle.kts) | Replace coarse calls/session lifetimes and version handshakes before removing generated bindings, libraries or build steps. |
| Protocol | [protocol modules](../../packages/healthmd-core-rust/crates/healthmd-protocol/src/lib.rs), [normative protocols](../../packages/contracts/direct-protocol/README.md) | Wire codecs, fingerprints, framing, pairing transcripts and crypto vectors are independent of React Native UI. Keep deployed versions and selector compatibility. |
| Portable operations | [operations crate](../../apps/cli/crates/healthmd-operations/src/lib.rs) | Port shared validation, scope, operation registry, normalization, receipts and stable errors once for CLI and MCP. |
| Direct client | [client crate](../../apps/cli/crates/healthmd-client/src/lib.rs), [development boundary guide](../../.agents/skills/healthmd-cli-development/SKILL.md) | Pairing, OS credentials, sockets, encrypted sessions, wake retries, durable spool, recovery and destination safety require host adapters and fault-injection parity. |
| CLI product | [command source](../../apps/cli/crates/healthmd-cli/src/main.rs), [features and dependencies](../../apps/cli/crates/healthmd-cli/Cargo.toml) | Preserve commands, executable identity, structured guidance/errors, text/JSON/artifact behavior and exit codes; replace installation, signing and upgrade paths. |
| MCP product | [MCP modules](../../apps/cli/crates/healthmd-mcp/src/lib.rs), [CLI MCP adapters](../../apps/cli/crates/healthmd-cli/src/mcp) | Port direct/read-only/Agent Data surfaces, charts, Apps, stdio, optional HTTP and OAuth configurations. A tool-list match alone is insufficient. |
| Agent Data | [data commands](../../apps/cli/crates/healthmd-cli/src/main.rs), [agent-data contracts](../../packages/contracts/agent-data/v1/contract.md) | Preserve local directory, SQLite and object-store backings, grants, revision/coverage precedence, ingestion and HTTP boundary policy separately from live-phone direct access. |
| Build/CI | [root Makefile](../../Makefile), [portable CI](../../.github/workflows/ci.yml), [native coordinator](../../scripts/native/verify.py), [six-group policy](../qa/two-minute-ci.md) | Replace toolchain/cache/generator/release assumptions gradually; keep six groups, the runner’s 110-second limit and complete 120-second workflow budget rather than adding a parallel permanent suite. |
| Publications/consumers | [source ownership](../../apps/website/docs-src/README.md), [external pin](../../apps/website/external-sources.json), [contract manifest](../../packages/contracts/manifest.json) | Registry docs, MCP catalogs, packaged skills, website samples and external Obsidian consumption all depend on source paths or bytes. Update generators, not generated copies by hand. |

### Mobile and Apple-family constraints

Apple currently includes SwiftUI applications, HealthKit capture/export services,
direct access, macOS services, watchOS and widgets. Android includes Compose,
Health Connect, foreground/background services, widgets, Wear and multiple
distribution flavors. These are native products today, not existing RN projects.
The first migration therefore introduces runtime hosting as well as replacing logic.

Historical export authority supports legacy/shadow/Rust choices, but newer sleep
profiles directly require the core. Audit all six renderer identities:
`apple-v7`, `apple-v8`, `apple-v11`, `android-frozen-v4`, `android-analytical-v5`, and
`android-sleep-v6`. Presence in source is not production qualification: preserve
the successor contracts’ existing staged admission restrictions. Do not treat profile strings as interchangeable with every
public document schema version. Newer semantics and render-input revisions must
not be downgraded to make an older native fallback usable.

Rust calls also occur outside the obvious export authority: registry/setup helpers,
direct fingerprints/framing, sleep-note merging, pinned engine/version metadata,
and resumed destination work. An import search is a starting point, not a complete
call graph: generated APIs, wrappers, build scripts and persisted engine tags matter.

Keep native ownership of HealthKit/Health Connect SDK statistics and authorization,
platform health-data protections, scoped storage/bookmarks/URI permissions, file
coordination, background budgets, purchases, widgets, watch communication and
notifications. Shared code receives bounded post-capture facts; it must not
replace provider aggregates with naive sample sums or infer permissions from
missing data. Apply the [cross-platform policy](cross-platform-unification-policy.md)
and capability classifications throughout.

For macOS, prefer a narrow JavaScript execution host for shared non-UI packages
first; evaluate JavaScriptCore versus a version-aligned React Native macOS host in
the feasibility phase. This is an unresolved engineering choice, not a claim that
a browser-style JS context supplies native Node APIs. Preserve sandbox, signing,
App Store distribution and Swift service behavior in either case.

Keep watchOS/Wear/widgets/extensions native. Generate immutable registry projections
and hand off versioned persisted snapshots when their current responsibilities
permit. Audit each independent process before deciding the host strategy. If an
extension needs newly shared logic synchronously or while the app is unavailable,
prove a supported bounded JS host, retain a narrowly scoped native adapter, or
redesign that handoff explicitly. Do not drop offline/background capabilities or
assume an iOS React Native runtime runs in watchOS/WidgetKit.

### CLI scope that an FFI-only audit would miss

The direct client owns security and recovery semantics: OS credential stores, trust
binding, directional encrypted sequence counters, packet limits, immutable request
fingerprints, spool validation and exactly-once destination commits. Preserve the
same installed identity for pairing and MCP. A Node invocation through an arbitrary
interpreter can change Keychain identity/upgrade behavior; signed distribution and
native credential probes are migration blockers until demonstrated.

Agent Data is a distinct product surface with directory/SQLite/object-store storage,
ingestion and five-tool MCP access. Its grants and query authorization cannot be
collapsed into direct phone permissions. Preserve schema migrations and optional
HTTP/OAuth/TLS behavior, including configurations that are disabled by default.
Neither the static website nor notification-only Wake becomes a health-data
execution or persistence path. Practice remains an isolated clinical boundary.

## Proposed package and dependency architecture

These names are proposals. Finalize ownership and exports once in the bootstrap
change, before agents implement against them.

| Proposed owner | Responsibility and allowed dependencies |
| --- | --- |
| `packages/healthmd-domain` | Pure DTO validation, registry projection, units, reducers, sleep/date authority, settings policy, capability selection. No React, RN, Node, filesystem, SDK or global clock dependencies. |
| `packages/healthmd-render` | Domain results to exact versioned artifacts, Markdown merges, destination-neutral path rules, incremental chunks and hashes through an injected provider. Depends on domain. |
| `packages/healthmd-protocol-ts` | Explicit wire codecs, transcript/fingerprint bytes, packet/transfer state machines and limits. Inject crypto; no sockets or credentials. |
| `packages/healthmd-operations-ts` | Shared CLI/MCP commands, validation, query scope, normalization, receipts and cancellation model. Depends on domain/protocol contracts, not React components. |
| `packages/healthmd-mobile` | RN runtime host integration and typed native-module specifications/adapters. Depends on pure packages; native code implements platform authority. |
| `apps/cli` successor TS source | Node runtime adapters, direct client, durable jobs, Agent Data, CLI/MCP, chart/image adapters, packaging. Coexists in a separate source/output subtree while Cargo remains authoritative. |
| Existing native app projects | Swift/Kotlin capture, lifecycle, permissions, destinations, secure storage and native shells. Add RN incrementally without replacing project identity or generated project files wholesale. |

Use one narrowly scoped package-management boundary for the new shared TS packages
and mobile bundle if resolution requires it. Record lockfile ownership and frozen
install commands. Do not absorb Practice, Wake, licensing Workers or website
lockfiles into it as an incidental convenience. Publish/consume explicit package
exports and build outputs; avoid sibling imports into private implementation files.

React components may call application operations; pure operations never import React.
Node adapters may use Node APIs; mobile bundles must reject those imports at build
time. Native/Node crypto, clock, locale/calendar, random IDs, filesystem and network
are explicit ports. Initial RN modules should exchange coarse bounded DTOs or binary
chunks with opaque session handles; never make one asynchronous call per sample.
Do not assume Codegen supports every domain type: keep lossless boundary strings
and byte encodings where required, with generated validators behind the boundary.

### Runtime/lifecycle contract

Define host readiness, bundle compatibility, open/append/finish/cancel/dispose and
failure codes before implementation. Freeze bundle/profile/registry/engine identity
for each operation and persisted job. Resume must select the pinned compatible
implementation or fail safely; it must never silently rerun with different semantics.

No production Metro dependency, remote code loading or network-fetched logic is
introduced by this plan. Package deterministic release JS bundles with native builds.
Keep secrets/key handles native; do not move long-lived keys into JS strings or
AsyncStorage. Convert native callbacks to bounded events with backpressure. Keep
large capture/spool data disk-backed, allow bounded incremental processing, and
ensure cancellation releases handles and native resources even after JS failure.

Android Headless JS is a possible service adapter, not evidence for iOS execution.
iOS continues to obey foreground/background/protected-data rules. A JS runtime
crash or reload must leave a resumable durable state, not a reported successful
export, acknowledged cancel, or partially trusted credential update.

## Compatibility contracts and blocking risks

| Hazard | Required implementation/gate |
| --- | --- |
| Integer precision | Preserve i64/u64 values, 128-bit accumulators, sequences, byte counts and exact timestamp parts using explicit decimal-string/byte DTOs and checked arithmetic; never round-trip them through unsafe JS numbers. Validate BigInt support in each chosen host and keep it out of unsupported JSON/Codegen boundaries. |
| Floating point | Preserve finite binary64 bit patterns, negative zero rules, rounding and established numeric serializers. Test exponent/decimal edge cases against Rust; `JSON.stringify` is not a substitute for exact historical serializers. |
| Canonical JSON | Match key ordering, omitted/null behavior, enum encodings, UUID/base64/date rules, escaping and duplicate-key rejection where required. Compare original bytes, not parsed/re-encoded objects. |
| Time/calendar | Preserve seconds/nanoseconds, captured source/calendar offsets, civil owner-day, DST, ISO weeks, month/year rollups and sleep wake-date authority. No ambient timezone, locale or `Date` defaults in pure code. |
| Unicode/path | Preserve normalization, collision/case rules and exact UTF-8 bytes. Generic JS string sorting and host path libraries do not automatically match Rust/native rules. |
| Crypto/wire | Use native/Node vetted primitives via ports; prove all pairing selectors, transcripts, SHA-256/HMAC-SHA256, X25519, ChaCha20-Poly1305, nonce/sequence and replay behavior with known vectors. Never implement new crypto algorithms for the port. |
| Filesystem authority | Reproduce directory identity, no-follow/symlink/race defenses, atomic replacement, fsync/durability, locking and digest-bound merge receipts. A preflight `realpath` plus ordinary write is insufficient; a narrow C/C++/Swift/OS adapter may be necessary on desktop. |
| Upgrade/recovery | Read old job, trust, SQLite and receipt versions; prove crash recovery at each commit boundary and interruption across upgrade. Define reverse compatibility or prevent downgrade while new jobs exist. |
| Runtime cost | Measure cold startup, peak memory, large exports, chunk throughput, cancellation latency and background completion against current implementations before selecting a host. Set explicit per-platform budgets from measured baselines, not invented numbers. |

Cryptography, filesystem capability safety, credentials and store packaging are the
highest-risk feasibility work. Do not translate those files mechanically and defer
their host assumptions until release week.

## Phased transition and acceptance gates

### Delivery rule: working checkpoints throughout

The phases below describe scope and dependencies, not large implementation batches.
The migration must proceed through small, independently verifiable milestones.
Keep the existing applications and CLI buildable and usable at every integrated
checkpoint. No milestone may depend on completing the entire rewrite to demonstrate
its behavior. A phase or work-package label is never an acceptable single dispatch
unit when it contains several independently deliverable operations or profiles.

Start with a complete, read-only operation through the actual packaged host and
native adapter, such as a registry/capability lookup. Then implement one historical
daily-export profile in shadow from captured input through the complete artifact
plan. Port only the semantic/rendering helpers needed for that slice. Verify it
before expanding to other profiles, sleep/rollups, destinations or protocol work.
Do not wait for all six renderers or all protocol helpers to begin integration.

| Checkpoint | Observable result | Required evidence before expanding |
| --- | --- | --- |
| Baseline | Existing products remain the reference implementation. | Record current owning checks and known failures; freeze synthetic compatibility cases and active authority. |
| First shared operation | One real read-only path executes TS through each selected host; current exports and CLI remain authoritative. | Exact result parity, packaged host compilation, failure/disposal checks and opted-in runtime checks; unrun runtime proof remains pending. |
| First export slice | One historical profile produces a complete TS artifact plan in shadow from the same captured input. | Exact ordered paths/bytes/errors, boundedness/cancellation, owning regressions and integrated native compile. |
| First authority switch | That one profile can use TS with an explicit compatible fallback and pinned job identity. | Profile-specific runtime/recovery qualification and rollback test; no other profile needs to migrate first. |
| Repeated feature slices | One additional profile, notes/merge operation, rollup or application policy moves at a time. | Repeat the same comparison, integration and promotion gates for each slice; preserve staged admission restrictions. |
| CLI read-only slices | A bounded command/MCP operation works through the replacement desktop host before write/export migration. | Grammar/output and authorization parity, synthetic transport/store checks; existing default CLI remains usable. |
| CLI stateful slices | Pairing, transfers, ingest and resume migrate as separately qualified complete operations. | Security, old-state upgrade and fault/recovery evidence for each operation before authority changes. |
| Retirement | Only already-qualified unused Rust edges are removed. | Completed rollback windows, affected consumer/packaging checks and clean replacement builds. |

Each milestone has a named operation/profile/platform scope, prerequisite receipts,
observable demonstration, exact checks, rollback method and a reviewable commit or
small PR sequence. At its end, record what works, what remains incumbent, failures,
unrun checks and the next bounded slice. Build/test evidence and runtime evidence
are separate. Device/runtime verification still requires explicit opt-in.

If a checkpoint fails, repair or revert that slice and keep the previous working
checkpoint. Independent research or pure-module work can continue, but downstream
authority changes cannot cross a failed gate. Parallel agents accelerate disjoint
work inside these boundaries; their output must not accumulate into one unverified
integration branch. Run affected regressions on each integrated slice, rather than
postponing verification to phase completion or Rust deletion.

### 0. Freeze contracts and prove feasibility

Inventory every Rust public function, caller, generated asset, output profile,
persisted engine pin and packaging consumer. Associate each with an owner, version,
fixture and replacement task. Record supported commands, tools, release targets,
runtime features and destination types from source rather than stale summaries.

Freeze synthetic characterization corpora from existing Rust/native tests. Add a
small Rust oracle runner for batch differential tests if existing entry points
cannot expose the needed behavior. Retain errors and failure states as well as
successful bytes. Do not regenerate expected results with the replacement.

Run bounded feasibility spikes: exact numeric/JSON serializer; RN coarse adapter
on both native projects; macOS non-UI execution; Node credentials and signed
upgrade identity on each desktop OS; safe file commits; large streamed rendering;
background cancellation/recovery; one read-only domain operation end to end.
Compilation is available without device launches; runtime proof requires the
user's explicit QA opt-in. Until that proof exists, runtime feasibility stays open.

Exit: accepted host/dependency choices, exact boundary types, evidence-backed
performance budgets, and no unresolved blocker in mandatory products. A failed
spike triggers a scoped design revision before bulk porting.

### 1. Establish the TS boundary and differential harness

Create pure packages, strict TypeScript configuration, runtime validators, frozen
dependencies and import-boundary checks. Pin actual RN/Hermes/Codegen/Xcode/Gradle
compatibility; avoid using a version from this proposal as an implementation pin.

Define injectable byte/crypto/time/cancellation/I/O ports, opaque handles and
structured health-free errors. Generate types from owning schemas where possible
without inventing a second schema authority. Support Node-host unit tests and
identical synthetic vectors for the eventual mobile runtime.

Exit: deterministic oracle comparisons, boundary conformance tests, malformed-input
and size-limit tests, plus a minimal packaged RN bundle compiling into both apps.
No authority promotion occurs here.

### 2. Port pure logical slices in parallel

Separate workers can own registry/setup/authority, semantic normalization/reducers,
sleep/calendar/rollups, each exact rendering profile, merge/path/stream utilities,
and protocol codecs/state machines once their interfaces and fixture partitions
are frozen. Newer profiles and historical profiles each need explicit coverage.

Every slice must compare against current Rust and relevant native fixtures, retain
its limits and failure codes, and run with injected nondeterminism. Port streaming
and cancellation with the algorithm rather than adding them after an unbounded
all-in-memory prototype. Do not move the registry's owning path in this phase.

Exit: exact output parity on the complete affected synthetic corpus and negative
tests, with no waived unexplained mismatch. Pure Node success is not Hermes proof.

### 3. Integrate native hosts and promote mobile logic

In parallel Apple/Android branches, replace adapters behind existing native seams.
Keep native capture and commits. Compare the same captured input/settings/profile
once, avoiding duplicate health queries. Shadow TS without writing destinations
or changing user-visible outcomes. Do not let TS shadow failure fail the incumbent
export. Freeze the operation's selected engine and revisions.

Introduce explicit migration modes such as incumbent, TS-shadow and TS-authority
without reinterpreting persisted `legacy`/`shadow`/`rust` values. For profiles with
no native fallback, incumbent remains Rust during the rollback window. Resume old
jobs using their compatible engine or an explicitly proven migration; promotion
does not authorize a silent fallback to an older profile.

After adapter parity, move duplicated application use cases into shared TS: settings
defaults/validation, profile selection, immutable operation planning, capability
resolution, shared setup interpretation, retry decisions and progress/error models.
Native scheduling still dispatches jobs and enforces OS execution limits. Audit
query evaluation and provider-specific policies separately; make each authority
transfer explicit instead of leaving a second native domain implementation hidden
behind the new RN UI. Keep native presentation and SDK facts at their ports.

Exercise direct services, notes/merge, Google Drive and other destination recovery,
automation and settings, not just the visible export button. Complete macOS and
extension/watch/widget decisions before removing the Apple core package.

Exit per profile/platform: deterministic fixtures, affected native regressions,
combined native compilation, approved runtime/background/security checks when
authorized, and recorded mismatch-free shadow/performance evidence. Retain a
working rollback for at least one generally available release after promotion;
new-format state must have an explicit rollback policy before promotion.

### 4. Replace CLI/client/MCP and Agent Data

This track can proceed alongside native integration once pure protocol/operations
interfaces stabilize. Use Node as the initial desktop runtime to align with the
repository's existing Node CI; choose and pin a supported release in the spike.
Bun or a self-contained executable is an alternative only after equivalent
credential, stream, SQLite, signing and packaging evidence. RN is not required in
the CLI dependency graph.

Port operations first, then direct transport/credentials/wake, durable jobs/raw/file
receivers, command adapters and MCP resources/charts. Independently port Agent Data
stores, ingest, grants and optional HTTP/OAuth surfaces. Reuse the same operations
for CLI and MCP, and keep cancellation/progress separate from terminal phone
acknowledgement. Keep live-phone query evaluation on its existing authority unless
separately proven and approved; this migration does not move health data to a server.

Require old/new command transcript comparisons, wire vectors, synthetic socket
peers, crash/restart and commit fault injection, corrupt/locked credential tests,
schema-v2 database/revision compatibility, strict MCP framing/concurrency bounds,
and feature-configuration parity. Qualify signed packages, wrappers, setup scripts,
Homebrew/other currently shipped installers and credential upgrades on supported
desktop systems. Existing crates.io releases remain historical artifacts; document
the replacement installation path instead of deleting or silently repurposing them.

Exit: each shipped product surface and feature has a parity receipt or an explicitly
approved product retirement. The minimal PR suite alone is insufficient for this
runtime/security/storage replacement.

### 5. Transfer ownership, remove Rust, and qualify releases

Only after promotion/rollback gates, relocate registry/generators to the accepted
neutral owner in a mechanical, byte-preserving change. Update manifest paths/hashes
only as justified; retain immutable fixture provenance and historical versions.
Update documentation sources and regenerate published references/catalogs/skills.

Remove first-party Rust sources and both Cargo workspaces only when every dependency
row is discharged. Remove UniFFI snapshots/config, Apple binary targets and prepare
scripts, Android JNI packaging/build dependencies, Rust toolchain/caches, cargo-dist
and crate publication paths, stale native verification steps and obsolete runtime
switches. Preserve Git history, migration evidence, published artifacts and immutable
fixtures; the target is no active Rust dependency, not zero occurrences of the word.

Replace CI group internals and failure/receipt tests while preserving contract,
core, operations, Practice, Wake and consumer boundary coverage. Measure the complete
hosted workflow against the existing time budget. Keep heavier runtime/signing and
OS packaging qualification outside that portable regression job.

Exit: clean frozen installs/builds on all supported products without first-party
Cargo/UniFFI prerequisites; required compatibility/recovery/security/consumer checks
pass; releases preserve independent versions and repository-wide Apple latest-release
policy; rollback/deletion approval is recorded separately from code-port completion.

## Verification strategy

During implementation, select focused owner checks from
[testing strategy](../testing-strategy.md), [CLI QA](../../apps/cli/docs/qa.md),
the contract manifest and the existing fixtures. Establish the following acceptance
layers without making every diagnostic suite a permanent PR requirement:

1. Exact pure differential tests: registry revisions; semantic v1/v2; render v1/v2;
   every profile; civil/sleep/workout range authority; rollups; paths/merge/streams;
   direct v1/v2/v3 and pairing selectors. Preserve hashes, order, bytes and errors.
2. Adapter conformance: native provider aggregates, lifecycle/cancel/disposal,
   bounded buffers, clocks/locale, signing and engine pins; run identical vectors in
   Node and the packaged mobile/macOS hosts. Jest/Node alone does not verify Hermes.
3. Persistence and authority: killed-process recovery, fsync/rename boundaries,
   concurrent processes, replay, trust replacement, invalid keys, old-job resume,
   database upgrade and grant isolation. Fail closed on mismatches and unavailable
   secure stores; never fall back to plaintext.
4. Consumer compatibility: contracts validator, native export/API/automation tests,
   CLI/MCP shared-asset drift, website/source generators and the exact external
   Obsidian revision. Public output changes require the full version workflow;
   the migration's default is unchanged public bytes.
5. Integration/release: inspect `make plan-native`, run combined `make verify-native`
   through the shared queue after coherent integration, and separately qualify
   affected release targets/flavors/architectures and signed desktop installers.
6. Explicitly opted-in runtime QA: startup/offline/background, HealthKit/Health
   Connect permissions/protected data, export interruption/resume, destination
   permissions, UI accessibility/navigation, widgets/watch/Wear and phone pairing.

Use synthetic fixtures only. Comparator receipts contain revision/profile IDs,
hashes, lengths, mismatch offset, timing and resource measurements, never captured
health values, user-derived paths, credentials or payload excerpts. Property/fuzz
tests supplement existing vectors rather than replacing source-owned expected bytes.

## Remaining decisions and qualification

Implementation is authorized. The first read-only coexistence slice pins React
Native 0.86.3 with Hermes 250829098.0.17 on mobile, Node 26.13.0 for desktop
development, and a separate packaged JavaScriptCore host on macOS. Portable checks
also cover Node 24.22.3. These choices do not qualify app runtime, background,
security, upgrade or release behavior. The incumbent engines and native screens
remain authoritative; no profile or persisted engine pin changes in this slice.

The following still require evidence beyond source inspection and compilation:

- Qualify the independent macOS host and process strategy without forcing a macOS
  UI rewrite or a runtime into watch/widget extensions.
- Qualify the pinned mobile hosts and desktop distribution strategy, including
  signed executable identity, host capabilities and dependency licensing.
- Set per-platform performance thresholds using captured baselines, and name owners
  for security/storage review, profile promotion and release qualification.
- Decide which shared mobile UI slices are part of the first release. Default:
  share domain logic first, retain native screens until runtime integration is stable.
- Authorize runtime/device QA when ready. No simulator, emulator, physical-device
  or Argent work is implied by this audit or by a later general implementation request.

The implementation agent loop may start with characterization and feasibility work
under these defaults. It must stop a dependent task when a required host/security
decision lacks evidence; it must not invent an answer to keep the queue moving.

## External technical evidence

Official documentation supports incremental RN integration into existing iOS and
Android projects and typed native-module boundaries:
[existing-app integration](https://reactnative.dev/docs/integration-with-existing-apps),
[Turbo Native Modules](https://reactnative.dev/docs/turbo-native-modules-introduction).
These support the proposed approach; they do not prove compatibility with this
repository's build settings or lifecycle requirements.

RN engines and host APIs differ, so pure packages need explicit runtime tests:
[JavaScript environment](https://reactnative.dev/docs/javascript-environment).
The documented background-task facility is
[Android Headless JS](https://reactnative.dev/docs/headless-js-android).
macOS is a separate platform integration:
[RN macOS introduction](https://microsoft.github.io/react-native-macos/docs/intro)
and [version alignment](https://microsoft.github.io/react-native-macos/docs/getting-started).
This motivates the separate host gate rather than assuming universal runtime support.

Node exposes host cryptography, but algorithm/version/encoding behavior still needs
exact protocol vectors and a pinned runtime:
[Node crypto](https://nodejs.org/api/crypto.html),
[Node 24 Web Crypto](https://nodejs.org/download/release/v24.7.0/docs/api/webcrypto.html).
These sources establish available primitives, not interoperability or secure
credential-storage equivalence.
