package com.healthmd.data.drive

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.test.core.app.ApplicationProvider
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshot
import com.healthmd.domain.exportengine.AndroidExportSettingsSnapshotCodec
import com.healthmd.domain.exportengine.LocalDailyAggregateExportPlanner
import com.healthmd.domain.exportengine.TypeScriptDailyShadowTestSupport
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.AndroidCaptureContext
import com.healthmd.domain.model.ExportFailureReason
import com.healthmd.domain.model.ExportFormat
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.model.FailedDateDetail
import com.healthmd.domain.model.FolderOrganization
import com.healthmd.domain.model.HealthProviderCaptureAuthority
import com.healthmd.domain.model.SleepDayAttribution
import com.healthmd.domain.model.WriteMode
import com.healthmd.domain.repository.HealthRepository
import io.mockk.Called
import io.mockk.coEvery
import io.mockk.mockk
import io.mockk.verify
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE_NEW
import java.nio.file.attribute.PosixFilePermissions
import java.time.LocalDate
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Actual Drive owner reads protected comparison inputs with no shipping snapshot producer. */
@RunWith(RobolectricTestRunner::class)
@Config(manifest = Config.NONE, application = Application::class, sdk = [35])
class GoogleDriveManualReadFirstOwnerTest {
    @Test
    fun historyReplaysOnlyAlreadyCapturedPrivateSnapshot(): Unit = runBlocking { exercise(viaHistory = true) }

    @Test
    fun sameHandleReplaysOnlyExactPrivateSnapshot(): Unit = runBlocking { exercise(viaHistory = false) }

    private suspend fun exercise(viaHistory: Boolean) {
        val root = TypeScriptDailyShadowTestSupport.root().toRealPath()
        val parent = root.resolve(".pi/rn-migration/M2/android-v4-profile-closure/manual-managed-drive-frontier-054de26/read-first-next/raw").toRealPath()
        val label = requireNotNull(System.getenv("HEALTHMD_MANUAL_DRIVE_READ_FIRST_LABEL"))
        require(label.matches(Regex("[a-z0-9][a-z0-9-]{0,63}")))
        val privatePermissions = PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------"))
        val out = Files.createDirectory(parent.resolve("$label-${if (viaHistory) "history" else "same-handle"}"), privatePermissions)
        val privateFiles = Files.createDirectory(out.resolve("private-no-backup"), privatePermissions).toFile()
        val context = object : ContextWrapper(ApplicationProvider.getApplicationContext<Context>()) {
            override fun getNoBackupFilesDir(): File = privateFiles
        }

        val date = LocalDate.parse("2026-03-15")
        val zone = ZoneId.of("UTC")
        val filename = "$date.json"
        val id = "8abf18c8-77a2-4813-85a2-f9ee5d059f9f"
        val parentId = "synthetic-folder"
        val objectId = "synthetic-file"
        val destination = GoogleDriveDestination(
            id = "synthetic-destination", accountReferenceId = "synthetic-account-ref",
            permissionId = "synthetic-permission", folderId = parentId,
            accountLabel = "Synthetic", folderLabel = "Synthetic",
            capabilities = GoogleDriveFolderCapabilities(canAddChildren = true), lastValidatedAtEpochMillis = 1,
        )
        val donor = TypeScriptDailyShadowTestSupport.cases(root).single { it.id == "steps-only" }
        val planItem = donor.plan().getValue("items").jsonArray.map { it.jsonObject }
            .single { it.getValue("relative_path").jsonPrimitive.content == "health/$filename" }
        val body = Base64.getDecoder().decode(planItem.getValue("content_base64").jsonPrimitive.content)
        val bodySha = "c3d3839b4e1f3b95e437cb5858aa0ca14434a74cdd67c9ab7997ef0546eed69d"
        assertEquals(125, body.size)
        assertEquals(bodySha, sha256Hex(body))

        val settings = donor.settings().copy(
            exportTarget = ExportTarget.GOOGLE_DRIVE, scheduledExportTarget = ExportTarget.DEVICE_FOLDER,
            exportFormat = ExportFormat.JSON, exportFormats = setOf(ExportFormat.JSON),
            subfolder = "", folderOrganization = FolderOrganization.FLAT, writeMode = WriteMode.OVERWRITE,
            executionSleepCaptureContext = null, executionSleepCaptureAuthorityIsFrozen = false,
        )
        val capture = AndroidCaptureContext(zone, SleepDayAttribution.NIGHT_BEGINS)
        val original = AndroidExportSettingsSnapshotCodec.encodeCanonical(
            AndroidExportSettingsSnapshot.capture(settings, null, zone, capture),
        )
        assertEquals(2, AndroidExportSettingsSnapshotCodec.decode(original).version)
        val provider = HealthProviderCaptureAuthority(selectedProviderId = "health_connect",
            providerIds = listOf("health_connect"), connectionIds = emptyMap())
        val providerJson = Json { encodeDefaults = true }.encodeToJsonElement(provider).jsonObject
        fun envelopeFor(operationId: String) = buildJsonObject {
            put("schema", "healthmd.drive.manual_resume")
            put("destination_fingerprint", destination.fingerprint)
            put("destination_id", destination.id)
            put("operation_id", operationId)
            put("output_settings", original)
            put("provider_authority", JsonObject(providerJson.toSortedMap()))
            put("version", 1)
        }.toString()
        val envelope = envelopeFor(id)
        assertNull(AndroidExportSettingsSnapshotCodec.decodeOrNull(envelope))
        assertNull(AndroidExportSettingsSnapshotCodec.decodeScheduledOrNull(envelope))
        val envelopeSha = sha256Hex(envelope.encodeToByteArray())
        val residual = date.plusDays(1)
        val captureEvidence = GoogleDriveCaptureEvidence(
            listOf(date.toString(), residual.toString()), listOf(date.toString()),
            listOf(FailedDateDetail(residual, ExportFailureReason.NO_HEALTH_DATA)),
        )
        val bundle = GeneratedExportBundle(
            operationId = id, profileId = null, source = "manual", dates = listOf(date),
            settingsSnapshotSha256 = envelopeSha, rendererPin = "android-frozen-v4:shadow",
            artifacts = listOf(GeneratedExportArtifact("synthetic-rendered-artifact", filename, "application/json",
                GeneratedArtifactWriteIntent.OVERWRITE, body)),
            settingsSnapshotJson = envelope, captureEvidence = captureEvidence,
        )

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val prefs = out.resolve("owner.preferences_pb").toFile()
            val dataStore = PreferenceDataStoreFactory.create(scope = scope) { prefs }
            val accounts = mockk<GoogleDriveAccountAuthorityStore>()
            coEvery { accounts.save(destination.accountReferenceId, "synthetic-opaque-test-account") } returns Unit
            val destinations = GoogleDriveDestinationStore(dataStore, accounts)
            val managed = GoogleDriveManagedObjectStore(dataStore)
            val journals = GoogleDriveJournalStore(context)
            destinations.save(destination, "synthetic-opaque-test-account")
            val pathHash = relativePathHash(destination.id, filename)
            managed.put(GoogleDriveManagedObject(destinationId = destination.id, relativePathHash = pathHash,
                objectId = objectId, parentId = parentId, expectedName = filename, mimeType = "application/json"))

            // Model a journal already staged by an owner. The real store creates and fsyncs the
            // file; this witness makes no claim about a future writer or encoding.
            val baselineBody = "{}".encodeToByteArray()
            val baseline = GoogleDriveRemoteMetadata(objectId, filename, "application/json", parents = listOf(parentId),
                version = "1", size = baselineBody.size.toLong(), sha256Checksum = sha256Hex(baselineBody))
            val completedBody = baseline.copy(version = "2", size = body.size.toLong(), sha256Checksum = bodySha)
            val session = "https://www.googleapis.com/upload/opaque-synthetic-session"
            val staged = journals.replaceFinalBytes(journals.create(bundle, destination), 0, body)
            val interrupted = staged.artifacts.single().copy(
                phase = GoogleDriveArtifactPhase.UPLOADING, objectId = objectId, parentId = parentId,
                baselineVersion = baseline.version, baselineSize = baseline.size, baselineSha256 = baseline.sha256Checksum,
                resumableSessionUri = session, acknowledgedOffset = 0L,
            )
            journals.save(staged.copy(artifacts = listOf(interrupted)))
            val before = (journals.load(id) as GoogleDriveJournalLoad.Found).journal
            assertEquals(3, before.version)
            assertEquals(envelope, before.settingsSnapshotJson)
            assertEquals(envelopeSha, before.settingsSnapshotSha256)
            assertEquals(bundle.digest, before.bundleDigest)
            val reader = checkNotNull(ManualDriveRetainedSnapshot.read(before))
            assertTrue(reader.matchesRequest(settings))
            assertFalse(reader.matchesRequest(settings.copy(executionProviderCaptureAuthorityIsFrozen = true)))
            assertFalse(reader.matchesRequest(settings.copy(executionSleepCaptureAuthorityIsFrozen = true)))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(source = "scheduled")))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(profileId = "synthetic-profile")))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(rendererPin = "android-sleep-v6:rust")))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(version = 2)))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(operationId = "wrong-id")))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(destinationId = "wrong-destination")))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(destinationFingerprint = "0".repeat(64))))
            assertNull(ManualDriveRetainedSnapshot.read(before.copy(settingsSnapshotSha256 = "0".repeat(64))))
            val providerKey = "\"selectedProviderId\":\"health_connect\""
            val rootMarker = "{\"schema\":\"healthmd.drive.manual_resume\""
            assertTrue(envelope.startsWith(rootMarker) && envelope.contains(providerKey))
            val malformed = listOf(
                " $envelope",
                envelope.dropLast(1),
                envelope.dropLast(1) + ",\"version\":1}",
                envelope.dropLast(1) + ",\"extra\":true}",
                envelope.replace(providerKey, "\"selectedProviderId\":\"different_provider\""),
                envelope.replace(providerKey, "\"selectedProviderId\":null"),
                envelope.replace("\"version\":1}", "\"version\":2}"),
                envelope + " ".repeat(100 * 1024),
            )
            for (raw in malformed) {
                assertTrue(ManualDriveRetainedSnapshot.claims(raw))
                assertNull(ManualDriveRetainedSnapshot.read(before.copy(
                    settingsSnapshotJson = raw, settingsSnapshotSha256 = sha256Hex(raw.encodeToByteArray()),
                )))
            }
            assertEquals(interrupted, before.artifacts.single())
            assertArrayEquals(body, checkNotNull(journals.readArtifact(id, interrupted)))
            val journalFile = privateFiles.resolve("google-drive-operations/$id/journal.json")
            val spoolFile = journalFile.parentFile.resolve(interrupted.spoolFile)
            val journalBytes = journalFile.readBytes()
            val dataStoreBytes = prefs.readBytes()
            val ownerOperation = journalFile.parentFile
            val ownedFiles = ownerOperation.walkTopDown().map { it.relativeTo(ownerOperation).path }.toList().sorted()

            val calls = mutableListOf<String>()
            val health = mockk<HealthRepository>()
            val authorization = mockk<GoogleDriveAccessTokenProvider>()
            val fakeToken = "synthetic-in-memory-only"
            coEvery { authorization.silentToken(destination) } coAnswers {
                calls += "authorize"
                GoogleDriveAccessTokenResult.Granted(fakeToken)
            }
            val api = mockk<GoogleDriveApi>()
            var remote = baseline
            coEvery { api.getMetadata(fakeToken, parentId, emptyMap()) } coAnswers {
                calls += "folder"
                DriveApiResult.Success(GoogleDriveRemoteMetadata(parentId, "Synthetic", GOOGLE_DRIVE_FOLDER_MIME_TYPE,
                    capabilities = GoogleDriveFolderCapabilities(canAddChildren = true)))
            }
            coEvery { api.getMetadata(fakeToken, objectId, emptyMap()) } coAnswers {
                calls += "file:${remote.version}"
                DriveApiResult.Success(remote)
            }
            coEvery { api.queryUpload(fakeToken, session, body.size.toLong()) } coAnswers {
                calls += "query:0"
                DriveApiResult.Success(GoogleDriveUploadStatus(0L, false))
            }
            coEvery { api.upload(fakeToken, session, any(), 0L) } coAnswers {
                assertArrayEquals(body, arg<ByteArray>(2))
                assertEquals(baseline, remote)
                calls += "upload:0:${body.size}:$bodySha"
                remote = completedBody
                DriveApiResult.Success(GoogleDriveUploadStatus(body.size.toLong(), true))
            }
            val runner = GoogleDriveDestinationRunner(destinations, managed, journals, authorization, api)
            val bundles = GeneratedExportBundleFactory(
                MarkdownExporter(), JsonExporter(), CsvExporter(), ObsidianBasesExporter(),
                dailyAggregatePlanner = LocalDailyAggregateExportPlanner { _, _ -> error("No renderer on this boundary") },
                testSeam = Unit,
            )
            val history = GoogleDriveExportOrchestrator(health, bundles, runner)
            val typed = listOf(FailedDateDetail(date, ExportFailureReason.FILE_WRITE_ERROR, "remote_conflict"))
            val legacyId = "74f75b24-23ab-4afd-9654-456730d56ec1"
            val legacyBundle = GeneratedExportBundle(
                legacyId, null, "manual", listOf(date), sha256Hex(original.encodeToByteArray()),
                before.rendererPin, bundle.artifacts, settingsSnapshotJson = original,
            )
            journals.create(legacyBundle, destination)
            val legacyFile = privateFiles.resolve("google-drive-operations/$legacyId/journal.json")
            val legacyBytes = legacyFile.readBytes()
            val legacySupplied = history.exportDates(listOf(date), settings, destination.id,
                operationId = legacyId, settingsSnapshotJson = envelopeFor(legacyId))
            assertEquals(typed, legacySupplied.failedDateDetails)
            assertArrayEquals(legacyBytes, legacyFile.readBytes())

            val multiId = "37684ca8-591a-4b13-b2a9-f90f0cfae45c"
            val multiEnvelope = envelopeFor(multiId)
            val multiBundle = GeneratedExportBundle(
                multiId, null, "manual", listOf(date, residual), sha256Hex(multiEnvelope.encodeToByteArray()),
                before.rendererPin, bundle.artifacts + GeneratedExportArtifact(
                    "synthetic-second-spool", "$residual.json", "application/json",
                    GeneratedArtifactWriteIntent.OVERWRITE, body,
                ), settingsSnapshotJson = multiEnvelope,
            )
            journals.create(multiBundle, destination)
            val multiFile = privateFiles.resolve("google-drive-operations/$multiId/journal.json")
            val multiBytes = multiFile.readBytes()
            val multiRefused = history.retryFromHistory(listOf(date), multiId, settings)
            assertEquals(typed, multiRefused.failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings, destination.id,
                operationId = multiId, settingsSnapshotJson = multiEnvelope).failedDateDetails)
            assertEquals(listOf(date, residual), history.retryFromHistory(listOf(date, residual), multiId, settings)
                .failedDateDetails.map { it.date })
            assertArrayEquals(multiBytes, multiFile.readBytes())
            val destinationMismatch = history.exportDates(listOf(date), settings, "wrong-destination", operationId = id)
            assertEquals(typed, destinationMismatch.failedDateDetails)
            assertEquals(mapOf(date to id), destinationMismatch.retryDriveOperationIds)
            assertEquals(0, destinationMismatch.successCount)
            assertEquals(0, destinationMismatch.artifactCount)
            assertEquals(typed, history.exportDates(listOf(date), settings, destination.id, source = "scheduled", operationId = id).failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings, destination.id, profileId = "wrong-profile", operationId = id).failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings.copy(filenameFormat = "edited-{date}"), destination.id, operationId = id).failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings.copy(executionSleepCaptureContext = capture.copy(zoneId = ZoneId.of("Europe/Berlin"))),
                destination.id, operationId = id).failedDateDetails)
            val differentProvider = HealthProviderCaptureAuthority(selectedProviderId = "different_provider",
                providerIds = listOf("different_provider"), connectionIds = mapOf("different_provider" to null))
            assertEquals(typed, history.exportDates(listOf(date), settings.copy(executionProviderCaptureAuthority = differentProvider),
                destination.id, operationId = id).failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings, destination.id,
                operationId = id, settingsSnapshotJson = original).failedDateDetails)
            assertEquals(typed, history.exportDates(listOf(date), settings, destination.id,
                operationId = "missing-owned-issue", settingsSnapshotJson = envelope).failedDateDetails)
            assertEquals(listOf(FailedDateDetail(residual, ExportFailureReason.FILE_WRITE_ERROR, "remote_conflict")),
                history.retryFromHistory(listOf(residual), id, settings).failedDateDetails)
            assertEquals(listOf(date, residual), history.retryFromHistory(listOf(date, residual), id, settings)
                .failedDateDetails.map { it.date })
            assertEquals(listOf(FailedDateDetail(residual.plusDays(1), ExportFailureReason.FILE_WRITE_ERROR, "remote_conflict")),
                history.retryFromHistory(listOf(residual.plusDays(1)), id, settings).failedDateDetails)
            verify { health wasNot Called }
            assertTrue(calls.isEmpty())
            assertEquals(baseline, remote)
            assertArrayEquals(journalBytes, journalFile.readBytes())
            assertArrayEquals(dataStoreBytes, prefs.readBytes())
            assertArrayEquals(body, spoolFile.readBytes())
            assertEquals(ownedFiles, ownerOperation.walkTopDown().map { it.relativeTo(ownerOperation).path }.toList().sorted())

            val resumed = if (viaHistory) {
                history.retryFromHistory(listOf(date), id, settings.copy(filenameFormat = "edited-{date}"))
            } else {
                history.exportDates(listOf(date), settings.copy(executionProviderCaptureAuthority = provider),
                    destination.id, operationId = id, settingsSnapshotJson = envelope)
            }
            assertTrue(resumed.isFullSuccess)
            assertEquals(1, resumed.artifactCount)
            assertEquals(mapOf(date to id), resumed.retryDriveOperationIds)
            assertTrue(resumed.failedDateDetails.isEmpty())
            assertTrue(resumed.freshCaptureRetryDates.isEmpty())
            assertEquals(listOf("authorize", "folder", "file:1", "query:0", "upload:0:${body.size}:$bodySha", "file:2"), calls)
            assertEquals(completedBody, remote)
            verify { health wasNot Called }
            val final = (journals.load(id) as GoogleDriveJournalLoad.Found).journal
            val expected = before.copy(artifacts = listOf(interrupted.copy(
                phase = GoogleDriveArtifactPhase.VERIFIED, acknowledgedOffset = body.size.toLong(),
            )), completedArtifactCount = 1)
            assertEquals(expected, final.copy(updatedAtEpochMillis = before.updatedAtEpochMillis))
            assertFalse(final.historyAcknowledged)
            assertArrayEquals(body, spoolFile.readBytes())
            assertEquals(ownedFiles, ownerOperation.walkTopDown().map { it.relativeTo(ownerOperation).path }.toList().sorted())
            val binding = (managed.lookup(destination.id, pathHash) as GoogleDriveManagedObjectLookup.Found).binding
            assertEquals(objectId, binding.objectId)
            assertEquals("2", binding.remoteVersion)
            assertEquals(bodySha, binding.sha256Checksum)

            Files.write(out.resolve("observation.json"), buildJsonObject {
                put("entrypoint", if (viaHistory) "history" else "same-handle")
                put("wrong_destination_error", destinationMismatch.failedDateDetails.single().errorDetails)
                put("legacy_supplied_private_error", legacySupplied.failedDateDetails.single().errorDetails)
                put("multi_captured_owner_error", multiRefused.failedDateDetails.single().errorDetails)
                put("history_journal_sha256", sha256Hex(journalBytes))
                put("history_store_sha256", sha256Hex(dataStoreBytes))
                put("runner_completed_artifacts", final.completedArtifactCount)
                put("outer_version", final.version)
                put("canonical_original_sha256", sha256Hex(original.encodeToByteArray()))
                put("private_inner_sha256", final.settingsSnapshotSha256)
                put("bundle_sha256", final.bundleDigest)
                put("spool_sha256", bodySha)
                put("spool_bytes", body.size)
                put("staged_phase", interrupted.phase.name)
                put("resumed_phase", final.artifacts.single().phase.name)
                put("remote_version", binding.remoteVersion)
                put("history_acknowledged", final.historyAcknowledged)
            }.toString().encodeToByteArray(), CREATE_NEW)
        } finally {
            scope.coroutineContext.job.cancelAndJoin()
        }
    }
}
