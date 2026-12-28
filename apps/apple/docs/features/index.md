# Health.md iOS Feature Documentation Index

This directory indexes Apple workflow guides. Code, tests, and configuration establish implemented behavior; normative contracts and product policy define the requirements. The table is documentation navigation and editorial planning, not a separate capability or release-status database.

Update an existing guide when its user workflow changes. Create a new page only when a distinct audience or task needs information not already covered; link the canonical website guide or reference instead of copying it. Use [`_template.md`](./_template.md) when a new guide is warranted.

Cross-platform rationale lives in [`docs/features/feature-parity.md`](../../../../docs/features/feature-parity.md); machine-readable classifications live in [`product-capabilities.json`](../../../../packages/contracts/product-capabilities.json). Video work is optional and belongs in the explicitly commissioned [`video-series.md`](./video-series.md) roadmap.

## Technical reference

The exhaustive source-generated field catalog and complete synthetic response showcases live in the [Health.md export reference](../reference/index.md). Feature pages explain workflows; the reference documents exact machine contracts.

## Draft status

All feature pages in the inventory below now have first-pass drafts. The next editorial pass should add screenshots, verify each workflow on device, and decide which pages are ready for the public docs site.

## Feature inventory

| Area | Feature | User promise | Docs status | Video priority | Primary source |
|---|---|---|---|---|---|
| Setup | [Onboarding](./onboarding.md) | First-run path for permissions, sample export preview, Obsidian plugin visualization, optional folder setup, unlock/free exports, and readiness. | Drafted | High | `HealthMd/iOS/Views/OnboardingView.swift` |
| Setup | [HealthKit permissions](./healthkit-permissions.md) | Connect Health.md to Apple Health and choose readable data types. | Drafted | High | `HealthKitManager`, `OnboardingView` |
| Setup | [Vault/folder selection](./vault-folder-selection.md) | Pick an Obsidian vault, iCloud Drive folder, or Files location for exports. | Drafted | High | `VaultManager`, `FolderPicker` |
| Export | [Manual date-range export](./manual-export.md) | Export one day or a range of days on demand. | Drafted | High | `ExportTabView`, `ExportOrchestrator` |
| Export | [Export profiles](./export-profiles.md) | Save named export configurations with independent settings and destinations. | Drafted | Medium | `ExportProfile`, `ExportProfileStore` |
| Export | [Export preview](./export-preview.md) | Inspect generated files before writing them to disk. | Drafted | Medium | `Shared/Views/ExportPreviewView.swift` |
| Export | [Metric selection](./metric-selection.md) | Select 225+ summary and archive-only definitions across 21 categories, with explicit special-access flows. | Drafted | High | `MetricSelectionView`, `HealthKitRecordCatalog` |
| Export | [Multi-format export](./multi-format-export.md) | Write Markdown, Obsidian Bases, JSON, and CSV in one export run. | Drafted | High | `AdvancedExportSettings`, `VaultManager` |
| Export | [Roll-up summaries](./rollup-summaries.md) | Generate weekly, monthly, and yearly summaries in every selected export format. | Drafted | Medium | `HealthRollupGenerator`, `Rollup*Exporter`, `ExportOrchestrator` |
| Export formats | [Markdown export](./markdown-export.md) | Human-readable daily health notes with optional frontmatter and grouped sections. | Drafted | High | `MarkdownExporter.swift` |
| Export formats | [Obsidian Bases export](./obsidian-bases.md) | Database-friendly frontmatter-only `.md` files. | Drafted | High | `ObsidianBasesExporter.swift` |
| Export formats | [JSON export](./json-export.md) | Schema-v13 summaries and typed providers plus the authoritative `healthmd.healthkit_records` v1 source archive. | Drafted | High | `JSONExporter`, `HealthKitRecordArchiveSerializer` |
| Export formats | [CSV export](./csv-export.md) | Summary rows plus canonical source objects as RFC 4180-safe JSON rows. | Drafted | Medium | `CSVExporter`, `HealthKitRecordArchiveSerializer` |
| Export formats | [Export schema contract](./export-schema.md) | Define schema v13, typed provider sections, canonical record completeness, ownership, migration, and parser guidance. | Drafted | High | `HealthMdExportSchema`, `HealthKitRecordArchive`, `ExportSchemaSignatureTests` |
| Export formats | [Data dictionary and roll-up rules](./data-dictionary.md) | Explain every exported key, unit, HealthKit identifier, and weekly/monthly/yearly aggregation rule. | Drafted | Low | `HealthMetricDataDictionary`, `HealthMetricRollupRule` |
| Formatting | [Date/time/unit preferences](./date-time-units.md) | Choose date style, time style, and metric/imperial units. | Drafted | Medium | `FormatCustomizationView.swift`, `FormatPreferences.swift` |
| Formatting | [Frontmatter customization](./frontmatter-customization.md) | Rename metric fields, choose snake_case/camelCase, add static and placeholder fields. | Drafted | High | `FrontmatterCustomizationView` |
| Formatting | [Markdown template customization](./markdown-template-customization.md) | Pick compact/standard/detailed/custom Markdown output. | Drafted | Medium | `MarkdownTemplateView`, `MarkdownExporter.swift` |
| Organization | [Filename templates](./filename-templates.md) | Use placeholders like `{date}`, `{year}`, `{YR}`, `{month}`, `{weekday}`, `{monthName}`, `{quarter}`, `{week}`, `{weekYear}`. | Drafted | High | `AdvancedExportSettings.swift` |
| Organization | [Folder organization](./folder-organization.md) | Use date-based subfolders like `{year}/{quarter}` or `{year}/{month}`. | Drafted | High | `AdvancedExportSettings.swift`, `VaultManager` |
| Organization | [Write modes](./write-modes.md) | Choose overwrite, append, or update/merge behavior when a file already exists. | Drafted | Medium | `WriteMode`, `MarkdownMerger.swift` |
| Obsidian | [Daily note injection](./daily-note-injection.md) | Merge health metrics into existing Obsidian daily notes. | Drafted | High | `DailyNoteInjectionView.swift`, `DailyNoteInjector.swift` |
| Advanced data | [Data Detail and Lossless Health Records](./time-series-data.md) | Choose daily summaries, selected timestamped series without the canonical archive, or complete selected HealthKit source capture. | Drafted | High | `HealthKitManager`, `HealthKitRecordCatalog`, `HealthKitRecordArchiveSerializer` |
| Advanced data | [Individual entry tracking](./individual-entry-tracking.md) | Derive separate timestamped notes from canonical source records and UUIDs. | Drafted | High | `IndividualTrackingView.swift`, `IndividualEntryExporter.swift` |
| Advanced data | [Mood / State of Mind](./mood-state-of-mind.md) | Export iOS State of Mind daily averages plus individual mood entries. | Drafted | High | `HealthData`, `SystemHealthStoreAdapter`, `IndividualEntryExporter` |
| Advanced data | [Workout details](./workout-details.md) | Preserve complete public workout graphs while keeping Markdown/Bases readable. | Drafted | High | `SystemHealthStoreAdapter+CanonicalWorkouts.swift` |
| Advanced data | [Clinician Report](./clinician-report.md) | Turn a date range of 11 key metrics into one on-device, accessible PDF to share with a clinician. | Drafted | Medium | `iOS/ClinicianReport/`, `Shared/ClinicianReport/` |
| Surfaces | [Widgets and Live Activity](./widgets.md) | Four home-screen health widgets plus a CLI-export Live Activity with lock-screen redaction. | Drafted | Low | `HealthMdWidgets/` |
| Surfaces | [Watch app and watch widgets](./watch-app.md) | Standalone watchOS dashboard plus ten watch-face widgets reading watch HealthKit. | Drafted | Low | `HealthMdWatch*` |
| Setup | [Share My Setup](./share-my-setup.md) | Move export preferences between devices in one bounded, reviewable file — no health data. | Needs QA | Medium | `Shared/SharedSetup/`, `SharedSetupCoordinator` |
| Advanced data | [Third-party integrations](./third-party-integrations.md) | WHOOP OAuth and provider sidecars staged behind `CONNECTED_APPS_WHOOP_ENABLED`; other providers remain deferred. | Beta | Medium | `Shared/Integrations`, `ExternalIntegrationManager`, `worker/oauth-broker` |
| Automation | [Scheduled exports](./scheduled-exports.md) | Run recurring exports at a selected time with notifications and retry handling. | Drafted | High | `ScheduleSettingsView.swift`, `SchedulingManager.swift`, `PushRegistrationManager.swift` |
| Automation | [Apple Shortcuts](./apple-shortcuts.md) | Trigger exports and retrieve health summaries from Shortcuts/Siri. | Drafted | High | `HealthMd/iOS/AppIntents` |
| Automation | [Direct iPhone CLI access](./cli-direct-iphone.md) | Serve exports and typed queries from a foreground iPhone to the standalone CLI/MCP. | Drafted | Medium | `IPhoneDirectCLIService.swift`, `DirectCLIPairingScannerView.swift` |
| Automation | [Agent-local API](./agent-local-api.md) | Loopback `/v1/agent/*` query, evidence, refresh, and job routes on the Mac app. | Drafted | Medium | `HealthMdAgentAPIService.swift`, `HealthMdControlServer.swift` |
| Automation | [Typed queries and evidence packets](./evidence-packets.md) | Bounded, typed metric/workout/coverage queries and factual evidence packets whose values cite their source records. | Drafted | Medium | `HealthMd/Shared/Query/*`, `EncryptedHealthContextQueryExecutor.swift` |
| Automation | [Local MCP server](./local-mcp.md) | Connect Codex or Claude to Health.md through the bundled `healthmd-mcp` helper or portable `healthmd mcp serve` for typed analysis, charts, and approved exports. | Drafted | Medium | `healthmd-mcp` helper, `apps/cli` portable server, `direct-protocol/v3` |
| Automation | [Encrypted query context store](./encrypted-query-context-store.md) | AES-256-GCM per-day encrypted local query context on the Mac. | Drafted | Low | `EncryptedHealthContextStore.swift` |
| Automation | [Bounded encrypted query executor](./bounded-encrypted-query-executor.md) | Bounded-memory paged queries over the encrypted Mac context store. | Drafted | Low | `EncryptedHealthContextQueryExecutor.swift` |
| Automation | [Mac CLI iPhone export trigger](./cli-mac-iphone-export.md) | Trigger an export from a connected, open iPhone using the Mac app or CLI. | Drafted | Medium | `SyncPayload.swift`, `HealthMdControlServer.swift`, `scripts/healthmd` |
| Automation | [Manual IP / Tailscale sync](./manual-ip-sync.md) | Connect iPhone to a Mac destination by address when Multipeer discovery cannot cross a Tailscale network. | Drafted | Low | `SyncMessage`, `MacExportJobExecutor` |
| Automation | [API Endpoint export](./api-endpoint-export.md) | Send selected Apple Health JSON directly from iPhone to a user-configured HTTP(S) endpoint. | Drafted | Medium | `APIExportSettings`, `APIExportClient`, `ExportTabView` |
| Automation | [Agent Data gateway export](./agent-data-gateway-export.md) | Upload exact exported artifact files from iPhone to a user-configured Agent Data gateway per ingestion protocol v1. | Drafted | Medium | `AgentDataGatewaySettings`, `AgentDataIngestClient`, `AgentDataGatewayExportRunner` |
| Automation | [CLI distribution](./cli-distribution.md) | Bundle the CLI in the Mac app while also supporting standalone terminal installs. | Drafted | Medium | `HealthMdCLI`, `HealthMd-macOS`, `scripts/healthmd` |
| Reliability | [Export history and retry](./export-history-retry.md) | Review recent export results and retry failed dates. | Drafted | Medium | `ExportHistory.swift`, `ScheduleSettingsView.swift` |
| Mac destination | [iPhone → Mac destination](./mac-sync.md) | Write iPhone-prepared v13 exports to Mac through encrypted, bounded, checksum-validated transfer. | Drafted | High | `SyncService.swift`, `ConnectedTransfer.swift` |
| Community | [Discord and feedback](./community-feedback.md) | Join the app community, send feedback, or open GitHub issues. | Drafted | Low | `SettingsTabView`, `FeedbackHelper.swift` |
| Purchase | [Full Access unlock](./full-access-unlock.md) | Explain the free export quota, subscriptions, lifetime plans, and restore behavior. | Drafted | Medium | `PurchaseManager.swift`, `PaywallView.swift` |
| Privacy | [Local-first privacy model](./privacy-local-first.md) | Explain that Health.md does not store user health data and document every user-directed destination. | Drafted | High | `README.md`, `PushRegistrationManager.swift` |

## Suggested video series order

1. **Health.md Beginner Walkthrough: Apple Health → Obsidian:** [Onboarding](./onboarding.md) + [Manual Export](./manual-export.md)
2. **How to Export Apple Health Data to Markdown:** [Markdown Export](./markdown-export.md)
3. **Append Apple Health Data to Your Obsidian Daily Note:** [Daily Note Injection](./daily-note-injection.md)
4. **Use Apple Health Data in Obsidian Bases:** [Obsidian Bases Export](./obsidian-bases.md)
5. **Customize Health.md File Names, Folders, and Templates:** [Filename Templates](./filename-templates.md) + [Folder Organization](./folder-organization.md)
6. **Automate Health.md with Scheduled Exports:** [Scheduled Exports](./scheduled-exports.md)
7. **Run Health.md from Apple Shortcuts:** [Apple Shortcuts](./apple-shortcuts.md)
8. **Track Mood / State of Mind in Obsidian:** [Mood / State of Mind](./mood-state-of-mind.md)
9. **Create a Lossless Apple Health Source Archive:** [Lossless Health Records](./time-series-data.md) + [Export Schema](./export-schema.md)
10. **Export Individual Health Entries from Canonical Records:** [Individual Entry Tracking](./individual-entry-tracking.md)
11. **Workout Deep Dive: Complete Public Graph + Readable Notes:** [Workout Details](./workout-details.md)
12. **Use Your Mac as a Local Destination for iPhone Health.md Exports:** [Mac Destination](./mac-sync.md)
13. **Send Apple Health Data to Your Own API:** [API Endpoint Export](./api-endpoint-export.md)
14. **Upload Export Artifacts to an Agent Data Gateway:** [Agent Data Gateway Export](./agent-data-gateway-export.md)
15. **Health.md Privacy Architecture: Where Your Data Goes:** [Privacy and Local-First Design](./privacy-local-first.md)

## Documentation rules

- Prefer user-facing language first; put implementation details at the bottom.
- Every feature page should include at least one concrete path/example output and link to a complete generated fixture for public data contracts.
- Never hand-edit files under `docs/reference/generated/`; regenerate them from production definitions.
- Add a video outline only for commissioned video work; a feature change does not require a new page or video.
- Call out limitations honestly, especially iOS locked-device behavior and HealthKit permission constraints.
- When screenshots are captured later, add a `Screenshots needed` checklist to each page.
