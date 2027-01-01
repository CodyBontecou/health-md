package com.healthmd.exportcontract

import com.healthmd.automation.AutomationReceiver
import com.healthmd.data.scheduler.ScheduledProfileDateWindow
import com.healthmd.data.scheduler.ScheduledProfileEntry
import com.healthmd.domain.model.CustomDatePattern
import com.healthmd.domain.model.DateFormatPreference
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportSettings
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.LocalDate

/**
 * Keeps Android product capability decisions aligned with the language-neutral
 * Apple/Android parity inventory. This is a build-time governance contract,
 * never a runtime health-data resource.
 */
class ProductCapabilityManifestTest {

    @Test
    fun androidAccountsForEveryProductCapability() {
        val inventory = Json.parseToJsonElement(manifestFile().readText()).jsonObject
        assertEquals("healthmd.product_capabilities", inventory.getValue("schema").jsonPrimitive.content)
        assertEquals(1, inventory.getValue("schema_version").jsonPrimitive.content.toInt())

        val profiles = inventory.getValue("output_profiles").jsonArray
            .map { it.jsonObject.getValue("id").jsonPrimitive.content }
            .toSet()
        assertEquals(setOf("apple-v8", "apple-v13", "android-frozen-v4", "android-analytical-v5", "apple-v12", "android-analytical-v7"), profiles)

        val capabilities = inventory.getValue("capabilities").jsonArray.map { it.jsonObject }
        val states = capabilities.associate { capability ->
            capability.getValue("id").jsonPrimitive.content to
                capability.getValue("platforms").jsonObject
                    .getValue("android").jsonObject
                    .getValue("state").jsonPrimitive.content
        }
        assertEquals("Capability IDs must be unique", capabilities.size, states.size)

        assertEquals(sharedCapabilities + androidCapabilities, idsWithState(states, "available"))
        assertEquals(appleCapabilities + setOf("source.private-platform-database", "apple.ads-purchase-attribution"), idsWithState(states, "unavailable"))
        assertEquals(
            setOf(
                "account.clinic-sync-requests",
                "account.clinic-invitation-links",
                "account.clinic-signed-policy",
                "account.clinic-daily-connection",
                "account.clinic-data-requests",
                "account.clinic-background-refresh",
                "export.scheduled-receiver-coverage",
                "core.shared-rust-profile-engine",
                "destination.google-drive",
                "automation.api-recovery-authority",
                "automation.watch-direct-api-sync",
                "direct.cli_agent_push_wake",
                "export.range-summary",
                "setup.share-portable-configuration",
            ),
            idsWithState(states, "planned"),
        )
        assertEquals(allCapabilities, states.keys)
        val cancellationCapability = capabilities.single {
            it.getValue("id").jsonPrimitive.content == "automation.cancel-active-export"
        }
        assertEquals(
            "shared",
            cancellationCapability.getValue("classification").jsonPrimitive.content,
        )
        val pushWakeCapability = capabilities.single {
            it.getValue("id").jsonPrimitive.content == "direct.cli_agent_push_wake"
        }
        assertEquals(
            "planned",
            pushWakeCapability.getValue("classification").jsonPrimitive.content,
        )

        val sleepAttributionCapability = capabilities.single {
            it.getValue("id").jsonPrimitive.content == "settings.sleep-attribution"
        }
        assertEquals(
            "shared",
            sleepAttributionCapability.getValue("classification").jsonPrimitive.content,
        )
        assertTrue(sleepAttributionCapability.getValue("profiles").jsonArray.isEmpty())

        val claimCapability = capabilities.single {
            it.getValue("id").jsonPrimitive.content == "account.myself_lifetime_claim"
        }
        assertEquals("shared", claimCapability.getValue("classification").jsonPrimitive.content)

        capabilities.forEach { capability ->
            val id = capability.getValue("id").jsonPrimitive.content
            val availability = capability.getValue("platforms").jsonObject
                .getValue("android").jsonObject
            when (availability.getValue("state").jsonPrimitive.content) {
                "unavailable" -> assertTrue(
                    "Unavailable Android capability $id must include a reason",
                    availability["reason"]?.jsonPrimitive?.content?.isNotBlank() == true,
                )
                "planned" -> assertTrue(
                    "Planned Android capability $id must include a target",
                    availability["target"]?.jsonPrimitive?.content?.isNotBlank() == true,
                )
            }
        }
    }

    @Test
    fun obsidianPluginPreviewIsAvailableOnAndroidAndAgreesWithApple() {
        val id = "viewer.obsidian-plugin-preview"
        val inventory = Json.parseToJsonElement(manifestFile().readText()).jsonObject
        val capability = inventory.getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == id }
        val platforms = capability.getValue("platforms").jsonObject
        val android = platforms.getValue("android").jsonObject
        val apple = platforms.getValue("apple").jsonObject

        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        assertEquals("available", android.getValue("state").jsonPrimitive.content)
        assertEquals("available", apple.getValue("state").jsonPrimitive.content)
        assertEquals(
            apple.getValue("state").jsonPrimitive.content,
            android.getValue("state").jsonPrimitive.content,
        )
        // An available capability carries no leftover planned target or unavailable reason.
        assertTrue(android["target"] == null)
        assertTrue(android["reason"] == null)

        val androidStates = inventory.getValue("capabilities").jsonArray.associate {
            val capabilityObject = it.jsonObject
            capabilityObject.getValue("id").jsonPrimitive.content to
                capabilityObject.getValue("platforms").jsonObject.getValue("android")
                    .jsonObject.getValue("state").jsonPrimitive.content
        }
        assertTrue(id !in idsWithState(androidStates, "planned"))
        assertTrue(id !in idsWithState(androidStates, "unavailable"))
        assertTrue(id in idsWithState(androidStates, "available"))
        assertTrue(id in sharedCapabilities)
    }

    @Test
    fun runOverlapPolicyIsAvailableOnBothPlatformsWithExistingEvidence() {
        val manifest = manifestFile()
        val capability = Json.parseToJsonElement(manifest.readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "automation.run-overlap-policy" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        // The choice is device-local, so no export output profile may claim it.
        assertTrue(capability.getValue("profiles").jsonArray.isEmpty())

        val platforms = capability.getValue("platforms").jsonObject
        assertEquals(setOf("apple", "android"), platforms.keys)
        platforms.forEach { (platform, availability) ->
            // Only the state: a leftover planned target or unavailable reason would contradict it.
            assertEquals(platform, setOf("state"), availability.jsonObject.keys)
            assertEquals(platform, "available", availability.jsonObject.getValue("state").jsonPrimitive.content)
        }

        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        val repository = manifest.parentFile.parentFile.parentFile
        assertEquals(emptyList<String>(), evidence.filterNot { File(repository, it).isFile })
        val androidSources = "apps/android/app/src/main/java/com/healthmd"
        assertTrue(
            "Evidence must cover the Android setting, its scheduling and its screen: $evidence",
            evidence.containsAll(
                listOf(
                    "$androidSources/data/scheduler/ProfileRunOverlapPolicy.kt",
                    "$androidSources/data/scheduler/ScheduledProfileScheduler.kt",
                    "$androidSources/presentation/schedule/AutomationDetailPane.kt",
                ),
            ),
        )
    }

    @Test
    fun includeTodayIsSharedOffByDefaultAndNamesTheBroadcastExtra() {
        val capability = Json.parseToJsonElement(manifestFile().readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "automation.include-today" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        // Exactly "available": no leftover planned target or unavailable reason.
        for (platform in listOf("apple", "android")) {
            assertEquals(
                mapOf("state" to "available"),
                capability.getValue("platforms").jsonObject.getValue(platform).jsonObject
                    .mapValues { it.value.jsonPrimitive.content },
            )
        }

        // The manifest states the default, and a new Android schedule follows it.
        val summary = capability.getValue("summary").jsonPrimitive.content
        assertTrue(summary, "default to ending yesterday" in summary)
        assertEquals(ScheduledProfileDateWindow.PAST_COMPLETE_DAYS, ScheduledProfileEntry(profileId = "p", anchorEpochDay = 0).dateWindow)

        // The extra the manifest names is the one the receiver reads.
        assertEquals("com.healthmd.android.extra.INCLUDE_TODAY", AutomationReceiver.EXTRA_INCLUDE_TODAY)
        val extra = AutomationReceiver.EXTRA_INCLUDE_TODAY.substringAfterLast('.')
        assertTrue(summary, "EXPORT_LAST_DAYS with the $extra extra" in summary)

        val repository = manifestFile().parentFile.parentFile.parentFile
        capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }.forEach { path ->
            assertTrue("Missing evidence $path", File(repository, path).isFile)
        }
    }

    @Test
    fun onlyUpdateChangedDaysIsSharedOnForNewSchedulesAndNamesItsAndroidLimits() {
        val id = "export.scheduled-incremental-days"
        val manifest = manifestFile()
        val capability = Json.parseToJsonElement(manifest.readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == id }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        // Which days a run writes is no output profile's business; the files themselves do not change.
        assertTrue(capability.getValue("profiles").jsonArray.isEmpty())
        // Android's entry equals Apple's: "available" only, the planned target is gone.
        val platforms = capability.getValue("platforms").jsonObject
        assertEquals(setOf("apple", "android"), platforms.keys)
        assertEquals(mapOf("state" to "available"), platforms.getValue("android").jsonObject.mapValues { it.value.jsonPrimitive.content })
        assertEquals(platforms.getValue("apple"), platforms.getValue("android"))

        // The manifest states both defaults, and Android's schedules follow them.
        val summary = capability.getValue("summary").jsonPrimitive.content
        assertTrue(summary, "new profiles opt in and schedules saved before the switch existed keep re-exporting" in summary)
        val entry = ScheduledProfileEntry(profileId = "p", anchorEpochDay = 0)
        assertEquals(true, entry.onlyUpdateChangedDays)
        val saved = Json.encodeToJsonElement(ScheduledProfileEntry.serializer(), entry).jsonObject
        val older = JsonObject(saved - "onlyUpdateChangedDays")
        assertEquals(false, Json.decodeFromJsonElement(ScheduledProfileEntry.serializer(), older).onlyUpdateChangedDays)

        // It says how Android detects changes and which Android runs still write every day.
        assertTrue(summary, "On Android, it uses one Health Connect changes token per profile and record type" in summary)
        for (limit in listOf("another health source", "raw snapshots", "range summary", "clinic-managed sending", "receiver-coverage")) {
            assertTrue(limit, limit in summary.substringAfter("On Android, ").substringBefore("keep the full window"))
        }

        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        val repository = manifest.parentFile.parentFile.parentFile
        assertEquals(emptyList<String>(), evidence.filterNot { File(repository, it).isFile })
        val incremental = "com/healthmd/data/scheduler/incremental/IncrementalScheduledExport"
        assertTrue(
            "Evidence must cover the Android planner, its runtime and their tests: $evidence",
            evidence.containsAll(
                listOf(
                    "apps/android/app/src/main/java/${incremental}Planner.kt",
                    "apps/android/app/src/main/java/${incremental}Runtime.kt",
                    "apps/android/app/src/test/java/${incremental}PlannerTest.kt",
                ),
            ),
        )

        // The parity table agrees: documented on both platforms and shared, not planned or a gap.
        val row = File(repository, "docs/features/feature-parity.md").readLines().single { "`$id`" in it }
            .split("|").map { it.trim() }
        assertEquals(row.toString(), listOf("✅ `scheduled-exports.md`", "✅ `scheduled-exports.md`", "shared"), row.subList(2, 5))
    }

    @Test
    fun filenamePrefixIsSharedEmptyByDefaultAndBackedByTheSharedSanitizerCases() {
        val manifest = manifestFile()
        val capability = Json.parseToJsonElement(manifest.readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "export.filename-prefix" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        // File names are not part of any export output profile.
        assertTrue(capability.getValue("profiles").jsonArray.isEmpty())
        // Android's entry equals Apple's: "available" only, no leftover planned target.
        val platforms = capability.getValue("platforms").jsonObject
        assertEquals(setOf("apple", "android"), platforms.keys)
        assertEquals(mapOf("state" to "available"), platforms.getValue("android").jsonObject.mapValues { it.value.jsonPrimitive.content })
        assertEquals(platforms.getValue("apple"), platforms.getValue("android"))

        // The manifest states the default, and Android's settings and file names follow it.
        val summary = capability.getValue("summary").jsonPrimitive.content
        assertTrue(summary, "empty (the default) leaves names unchanged" in summary)
        assertEquals("", ExportSettings().filenamePrefix)
        assertEquals(
            "health/2026-12-09.md",
            ExportSettings().aggregateRelativePath(LocalDate.of(2026, 12, 9), ExportFormat.MARKDOWN),
        )

        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        val repository = manifest.parentFile.parentFile.parentFile
        assertEquals(emptyList<String>(), evidence.filterNot { File(repository, it).isFile })
        assertTrue(
            "Evidence must cover the Android setting, its screen and the shared sanitizer cases: $evidence",
            evidence.containsAll(
                listOf(
                    "apps/android/app/src/main/java/com/healthmd/domain/model/ExportSettings.kt",
                    "apps/android/app/src/main/java/com/healthmd/presentation/schedule/AutomationProfilePages.kt",
                    "packages/contracts/filename-prefix/cases.json",
                ),
            ),
        )
    }

    @Test
    fun dataDictionaryIsSharedOnForNewInstallsAndOffForExistingOnes() {
        val manifest = manifestFile()
        val capability = Json.parseToJsonElement(manifest.readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "export.data-dictionary" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        for (platform in listOf("apple", "android")) {
            assertEquals(
                mapOf("state" to "available"),
                capability.getValue("platforms").jsonObject.getValue(platform).jsonObject.mapValues { it.value.jsonPrimitive.content },
            )
        }

        // The manifest names the file and the defaults, and Android's settings follow both.
        val summary = capability.getValue("summary").jsonPrimitive.content
        assertTrue(summary, ExportSettings.DATA_DICTIONARY_FILENAME in summary)
        assertTrue(summary, "On by default for new installs" in summary)
        assertTrue(ExportSettings.newInstallDefaults().includeDataDictionary)
        assertEquals(false, Json.decodeFromString(ExportSettings.serializer(), "{}").includeDataDictionary)

        val repository = manifest.parentFile.parentFile.parentFile
        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(emptyList<String>(), evidence.filterNot { File(repository, it).isFile })
    }

    @Test
    fun zipExportIsSharedOffByDefaultAndNamesTheFileAsAndroidDoes() {
        val manifest = manifestFile()
        val capability = Json.parseToJsonElement(manifest.readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "export.zip-archive" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        for (platform in listOf("apple", "android")) {
            assertEquals(
                mapOf("state" to "available"),
                capability.getValue("platforms").jsonObject.getValue(platform).jsonObject.mapValues { it.value.jsonPrimitive.content },
            )
        }

        val summary = capability.getValue("summary").jsonPrimitive.content
        assertTrue(summary, "Off by default" in summary)
        assertEquals(false, ExportSettings.newInstallDefaults().archiveExportFiles)
        assertEquals(false, Json.decodeFromString(ExportSettings.serializer(), "{}").archiveExportFiles)
        val days = listOf(java.time.LocalDate.parse("2026-05-12"), java.time.LocalDate.parse("2026-05-14"))
        for (dates in listOf(days.take(1), days)) {
            val name = ExportSettings(subfolder = "").exportArchiveRelativePath(dates)
            assertTrue(name, name.replace(Regex("\\d{4}-\\d{2}-\\d{2}"), "yyyy-MM-dd") + " for" in summary)
        }

        val repository = manifest.parentFile.parentFile.parentFile
        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(emptyList<String>(), evidence.filterNot { File(repository, it).isFile })
    }

    @Test
    fun customDatePropertyPatternIsSharedPinnedByTheCaseTableAndNotPortableInSharedSetupV2() {
        val capability = Json.parseToJsonElement(manifestFile().readText()).jsonObject
            .getValue("capabilities").jsonArray.map { it.jsonObject }
            .single { it.getValue("id").jsonPrimitive.content == "export.custom-date-property-pattern" }
        assertEquals("shared", capability.getValue("classification").jsonPrimitive.content)
        // Exactly "available": Android's planned target is gone and Apple is unchanged.
        for (platform in listOf("apple", "android")) {
            assertEquals(
                mapOf("state" to "available"),
                capability.getValue("platforms").jsonObject.getValue(platform).jsonObject
                    .mapValues { it.value.jsonPrimitive.content },
            )
        }

        // The formats and the fallback the manifest names are the ones Android writes.
        val summary = capability.getValue("summary").jsonPrimitive.content
        val date = LocalDate.of(2026, 1, 13)
        val euDash = DateFormatPreference.EU_DASH
        assertTrue(summary, "EU Dash preset (${euDash.pattern}, ${euDash.format(date)})" in summary)
        assertTrue(summary, "Custom pattern built from the filename date placeholders (${CustomDatePattern.DEFAULT}) on both platforms" in summary)
        assertTrue(summary, "an empty or invalid pattern writes ISO 8601" in summary)
        for (unusable in listOf("", "{day}: {month}")) {
            assertEquals("2026-01-13", DateFormatPreference.CUSTOM.format(date, unusable))
        }

        // Frozen Shared Setup v2 still cannot carry either format.
        assertTrue(summary, "Frozen Shared Setup v2 carries neither EU Dash nor custom patterns, so both platforms refuse to share" in summary)

        val evidence = capability.getValue("evidence").jsonArray.map { it.jsonPrimitive.content }
        assertTrue("packages/contracts/date-property-patterns/cases.json" in evidence)
        val repository = manifestFile().parentFile.parentFile.parentFile
        evidence.forEach { path -> assertTrue("Missing evidence $path", File(repository, path).isFile) }
    }

    @Test
    fun productOnlyAutomationInventoryHasConcreteAndroidTargetWithoutMetricAuthority() {
        val supplemental = File(manifestFile().parentFile, "product-automation-capabilities-v1.json")
        val inventory = Json.parseToJsonElement(supplemental.readText()).jsonObject
        assertEquals("healthmd.product_automation_capabilities", inventory.getValue("schema").jsonPrimitive.content)
        assertEquals("1", inventory.getValue("schema_version").jsonPrimitive.content)
        assertEquals("false", inventory.getValue("metric_authority").jsonPrimitive.content)
        val capability = inventory.getValue("capabilities").jsonArray.single().jsonObject
        assertEquals("automation.refresh-encrypted-desktop-context", capability.getValue("id").jsonPrimitive.content)
        assertEquals("planned", capability.getValue("classification").jsonPrimitive.content)
        for (platform in listOf("apple", "android")) {
            val availability = capability.getValue("platforms").jsonObject.getValue(platform).jsonObject
            assertEquals("planned", availability.getValue("state").jsonPrimitive.content)
            assertTrue(availability.getValue("target").jsonPrimitive.content.isNotBlank())
        }
    }

    private fun idsWithState(states: Map<String, String>, state: String): Set<String> =
        states.filterValues { it == state }.keys

    private fun manifestFile(): File {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            val candidate = File(directory, "packages/contracts/product-capabilities.json")
            if (candidate.isFile) return candidate
            directory = directory.parentFile
        }
        error("Could not locate packages/contracts/product-capabilities.json")
    }

    private companion object {
        val sharedCapabilities = setOf(
            "analytics.app-milestones",
            "support.native-review-introduction",
            "support.local-reporting-fallback",
            "account.clinic-sponsored-access",
            "viewer.obsidian-plugin-preview",
            "purchase.free-export-journey",
            "account.myself_lifetime_claim",
            "export.custom-date-property-pattern",
            "export.daily-files",
            "export.iso-week-paths",
            "export.filename-prefix",
            "export.data-dictionary",
            "export.range-summary-file",
            "export.zip-archive",
            "export.sleep-summary",
            "export.activity-basics",
            "export.cardiorespiratory-summary",
            "export.vitals-and-body",
            "export.nutrient-totals",
            "export.mindfulness-sessions",
            "export.selected-time-series-detail",
            "export.per-group-detail-selection",
            "export.compatibility-detail-expansion",
            "export.completed-workouts",
            "export.mobility-and-performance",
            "export.profiles",
            "export.agent-data-gateway",
            "export.scheduled-incremental-days",
            "export.scheduled-today-refresh",
            "core.shared-rust-metric-registry",
            "automation.cancel-active-export",
            "automation.discard-pending-recovery",
            "automation.composer-field-checks",
            "automation.run-overlap-policy",
            "automation.include-today",
            "direct.full_public_authorized_corpus",
            "direct-cli.shared-qr-pairing",
            "direct.full_public_authorized_corpus",
            "direct.cli_agent_wake",
            "direct.full_public_authorized_corpus",
            "diagnostics.local_bundle",
            "settings.sleep-attribution",
            "export.coverage-calendar",
        )

        val appleCapabilities = setOf(
            "purchase.family-sharing",
            "apple.lossless-healthkit-archive",
            "apple.medication-dose-events",
            "apple.state-of-mind",
            "apple.workout-effort-score",
            "apple.wrist-temperature",
            "apple.hearing-and-symptoms",
            "apple.typed-whoop-provider-section",
        "authorization.history-window-detection",
        )

        val androidCapabilities = setOf(
            "android.activity-intensity",
            "android.planned-workouts",
            "android.menstruation-periods",
            "android.personal-health-records",
            "android.nutrition-meals",
            "android.contextual-source-fields",
            "android.skin-temperature",
            "export.sleep-session-detail",
        )

        val allCapabilities = sharedCapabilities + appleCapabilities + androidCapabilities + setOf(
            "account.clinic-sync-requests",
            "account.clinic-invitation-links",
            "account.clinic-signed-policy",
            "account.clinic-daily-connection",
            "account.clinic-data-requests",
            "account.clinic-background-refresh",
            "export.scheduled-receiver-coverage",
            "source.private-platform-database",
            "apple.ads-purchase-attribution",
            "automation.api-recovery-authority",
            "automation.watch-direct-api-sync",
            "direct.cli_agent_push_wake",
            "export.coverage-calendar",
            "export.range-summary",
            "setup.share-portable-configuration",
            "destination.google-drive",
            "account.myself_lifetime_claim",
            "core.shared-rust-profile-engine",
            "settings.sleep-attribution",
            "viewer.obsidian-plugin-preview",
        )
    }
}
