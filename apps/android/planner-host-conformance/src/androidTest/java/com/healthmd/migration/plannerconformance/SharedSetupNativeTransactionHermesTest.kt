package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.healthmd.sharedsetup.OneReadVerificationFaultDataStore
import com.healthmd.sharedsetup.SharedSetupCandidateAssertions
import com.healthmd.sharedsetup.SharedSetupV2Codec
import com.healthmd.sharedsetup.SharedSetupV2Mapper
import com.healthmd.sharedsetup.SharedSetupV2ProfileImportMode
import com.healthmd.sharedsetup.SharedSetupV2ProfilePersistence
import com.healthmd.sharedsetup.SharedSetupV2ProfileTransaction
import com.healthmd.sharedsetup.SharedSetupV2ProfileTransactionException
import com.healthmd.sharedsetup.SharedSetupV2ProfileTransactionFailure
import com.healthmd.sharedsetup.SharedSetupVersionedDecodeResult
import com.healthmd.sharedsetup.syntheticSharedSetupRegistry
import com.healthmd.typescripthost.HealthMdDailyShadowHost
import java.io.File
import java.time.ZoneId
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class SharedSetupNativeTransactionHermesTest {
    @Test fun observesNativeCommitsRollbackAndUndoInPackagedHermes() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(StrictSyntheticRunner.PACKAGE, context.packageName)
        assertEquals(Application::class.java, context.applicationContext.javaClass)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val file = File(context.cacheDir, "shared-setup-witness-${UUID.randomUUID()}.preferences_pb")
        val store = PreferenceDataStoreFactory.create(scope = scope, produceFile = { file })
        try {
            val fixture = context.assets.open("transaction-scenarios-v1.json").bufferedReader().use { it.readText() }
            val scenario = Json.parseToJsonElement(fixture).jsonObject.getValue("scenario").jsonObject
            assertEquals("synthetic_local_transaction_test_only", scenario.getValue("scope").jsonPrimitive.content)
            val source = scenario.getValue("source_document").jsonObject
            val document = SharedSetupV2Codec(syntheticSharedSetupRegistry).decode(source.toString().encodeToByteArray())
            check(document is SharedSetupVersionedDecodeResult.Valid)
            val plan = SharedSetupV2Mapper(syntheticSharedSetupRegistry).planImport(document.document)
            val selection = scenario.getValue("caller_selection").jsonArray.map { it.jsonPrimitive.content }
            val constructor = HealthMdDailyShadowHost::class.java.getDeclaredConstructor(Context::class.java, String::class.java)
            constructor.isAccessible = true
            constructor.newInstance(context, "assets://healthmd-shared-setup-candidate.android.js").use { host ->
                // Both consumers use precisely the source document embedded in the attested asset.
                val observe: (JsonObject, JsonObject) -> JsonObject = { submitted, request ->
                    check(submitted == source)
                    val control = buildJsonObject { put("target", "android"); put("request", request) }.toString()
                    val reply = Json.parseToJsonElement(host.execute(control, "")).jsonObject
                    Json.parseToJsonElement(reply.getValue("result").jsonPrimitive.content).jsonObject
                }

                // Seed through the real transaction to exercise an existing disabled schedule and retained sidecar row.
                transaction(store, seedId).apply(plan, listOf("profile-001"), SharedSetupV2ProfileImportMode.REPLACE).getOrThrow()
                store.edit { it.remove(SharedSetupV2ProfilePersistence.undoKey) }
                val before = store.data.first()
                assertEquals(seedId, SharedSetupCandidateAssertions.sidecar(before).single().profileId)
                assertEquals(seedId, SharedSetupCandidateAssertions.schedules(before).single().profileId)

                for (mode in SharedSetupV2ProfileImportMode.entries) {
                    val owner = transaction(store, firstId, secondId)
                    val result = owner.apply(plan, selection, mode).getOrThrow()
                    val actual = store.data.first()
                    assertNotEquals(before.asMap(), actual.asMap())
                    assertNotNull(actual[SharedSetupV2ProfilePersistence.undoKey])
                    SharedSetupCandidateAssertions.compare(observe, source, selection, mode, before, actual, result.nativeProfileIdsByBundleId)
                    assertEquals(actual.asMap(), store.data.first().asMap())
                    owner.undo().getOrThrow()
                    assertEquals(before.asMap(), store.data.first().asMap())
                    assertEquals(SharedSetupV2ProfileTransactionFailure.NO_UNDO, failure(owner.undo()))
                    assertEquals(before.asMap(), store.data.first().asMap())
                }

                store.edit { it[SharedSetupV2ProfilePersistence.undoKey] = "previous-test-undo" }
                val beforeFailure = store.data.first()
                val faulting = OneReadVerificationFaultDataStore(store)
                val mode = SharedSetupV2ProfileImportMode.ADD
                val result = transaction(faulting, firstId, secondId).apply(plan, selection, mode)
                assertEquals(SharedSetupV2ProfileTransactionFailure.COMMIT_VERIFICATION_FAILED, failure(result))
                val attempted = requireNotNull(faulting.attempted)
                val identities = SharedSetupCandidateAssertions.sidecar(attempted)
                    .filter { it.profileId != seedId }.associate { it.sourceBundleId to it.profileId }
                SharedSetupCandidateAssertions.compare(observe, source, selection, mode, beforeFailure, attempted, identities)
                assertEquals(beforeFailure.asMap(), store.data.first().asMap())
            }
        } finally {
            scope.cancel()
            file.delete()
        }
    }

    private fun transaction(store: DataStore<Preferences>, vararg ids: String): SharedSetupV2ProfileTransaction {
        val allocator = ids.iterator()
        return SharedSetupV2ProfileTransaction(
            store, syntheticSharedSetupRegistry, { allocator.next() }, { 1_800_000_000_000L },
            { ZoneId.of("America/New_York") }, testing = Unit,
        )
    }

    private fun failure(result: Result<*>): SharedSetupV2ProfileTransactionFailure =
        (result.exceptionOrNull() as SharedSetupV2ProfileTransactionException).reason

    private companion object {
        const val seedId = "10000000-0000-4000-8000-000000000001"
        const val firstId = "30000000-0000-4000-8000-000000000101"
        const val secondId = "30000000-0000-4000-8000-000000000103"
    }
}
