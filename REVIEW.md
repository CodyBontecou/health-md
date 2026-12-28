# Reviewing Health.md

Health.md turns HealthKit and Health Connect data into files people build vaults and automations on, so a bad
change either moves health data somewhere it shouldn't go or quietly breaks those files. A change fails when it:

- **Sends health data where the user didn't choose.** Health data leaves the device only through a destination
  the user set up: an export folder, a paired Mac or CLI over the direct protocol, their own API endpoint, or a
  connected provider (`apps/apple/docs/features/privacy-local-first.md`,
  `apps/android/docs/features/privacy-local-first.md`). Health values, paths, payloads and HealthKit error text
  stay out of logs, analytics and the Workers under `apps/apple/worker/`; Apple diagnostics go through
  `HealthKitSafeLogging.swift`. Committed tests and fixtures use the synthetic test modes, never real health data.
- **Crosses the wake or practice boundary.** `apps/wake` is notification-only: it never receives, stores, logs or
  returns health values, dates, request arguments, device tokens or raw keys. `apps/practice` is synthetic-only and
  never imports from, proxies through or shares stores with the website or other Workers (each component's
  `AGENTS.md`).
- **Changes export output without a version.** Markdown/frontmatter, JSON and CSV output is a public contract for
  Obsidian and scripts. A changed exporter, metric or unit mapping, frontmatter key, CSV header or JSON shape bumps
  `HealthMdExportSchema.version` in `apps/apple/HealthMd/Shared/Export/HealthMetricsDictionary.swift` and adds a
  new `export_schema_signature_v<n>.json` (`apps/apple/AGENTS.md`). Shipped profiles (Apple v5–v8, v11 and v12, Android frozen
  v4 and analytical v5, direct protocol v1/v2) never change in place (`packages/healthmd-core-rust/AGENTS.md`).
- **Edits a fixture to make CI pass.** Schema signatures, canonical vectors and consumer fixtures change only as
  the explained result of an intentional contract change, and the PR names every affected consumer: Apple,
  Android, core, CLI, website and the external Obsidian plugin (root `AGENTS.md`).
- **Fakes parity or drops a platform silently.** Apple and Android stay unified where both OSes allow it
  (`docs/architecture/cross-platform-unification-policy.md`). Unsupported metrics are omitted, never exported as
  zero; non-equivalent values keep distinct IDs (HealthKit HRV SDNN vs Health Connect RMSSD). A one-platform change
  to a shared capability marks the other `planned` or `unavailable` in `packages/contracts/product-capabilities.json`.
- **Puts platform work in the Rust core.** `healthmd-core` stays synchronous, deterministic and free of
  filesystem, network, environment and logging. No business logic in `healthmd-core-uniffi` or generated
  bindings, no FFI call per sample, FFI errors are stable health-free codes, and panics never cross the boundary
  (`packages/healthmd-core-rust/AGENTS.md`).
- **Breaks the F-Droid build's promises.** Play Billing, attribution, onboarding analytics and direct cloud
  providers stay in `apps/android/app/src/play/`. F-Droid (`app/src/fdroid/`) has full access with no paywall,
  purchase or telemetry code, and the channel never changes export bytes (`apps/android/README.md`,
  `apps/android/docs/distribution-channels.md`).
- **Commits a secret.** Play signing stays in `local.properties`, Worker credentials are Wrangler secrets, and
  `scripts/ci/test_no_hardcoded_secrets.py` must keep passing without new exemptions.
- **Blows the CI budget.** `scripts/ci/run.py` runs six groups at 90 s each and 110 s overall. New coverage goes
  into an existing group's journey, and native, simulator or device suites don't become PR requirements
  (`docs/qa/two-minute-ci.md`).
- **Mixes release lanes.** Apple (`v<version>`), CLI (`healthmd-cli/v<version>`) and Android
  (`android/v<version>`) version and tag independently; non-Apple automation must not rely on
  `/releases/latest` (root `AGENTS.md`).

Every concern cites a file and line.

Skip: generated UniFFI bindings (`apps/android/healthmd-core/src/main/kotlin/com/healthmd/core/healthmd_core_uniffi.kt`,
`apps/apple/Packages/HealthMdCoreRust/Bindings/`) except to flag a hand edit, synced website output
(`apps/website/visualizations/`), screenshots, `docs/evidence/`, `docs/migration/`, and lockfiles unless a
dependency changed on purpose.
