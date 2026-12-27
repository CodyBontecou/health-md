package com.healthmd.testing.clinic

import android.content.Context
import com.healthmd.data.billing.ClinicLicensingAPI
import com.healthmd.data.billing.ClinicLicensingConfiguration
import com.healthmd.data.billing.ClinicLicensingException
import com.healthmd.data.billing.ClinicLicensingReply
import com.healthmd.data.billing.ClinicPreviewReply
import com.healthmd.data.billing.ClinicSyntheticEnvironment
import com.healthmd.data.clinicsync.ClinicSyncControlSender
import com.healthmd.data.clinicsync.ClinicSyncExportLauncher
import com.healthmd.data.clinicsync.ClinicSyncExportResult
import com.healthmd.data.clinicsync.ClinicSyncPushTransport
import com.healthmd.data.clinicsync.ClinicSyncWakeService
import com.healthmd.data.settings.ExportProfileRepository
import com.healthmd.domain.billing.ClinicDataRequest
import com.healthmd.domain.billing.ClinicRequestKey
import com.healthmd.domain.billing.ClinicSelectionReport
import com.healthmd.domain.model.ExportHistoryEntry
import com.healthmd.domain.model.ExportSource
import com.healthmd.domain.model.ExportTarget
import com.healthmd.domain.repository.ExportHistoryRepository
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.time.LocalDate
import java.util.Base64
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.delay
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * E2E-only synthetic clinic (fictional "Example Clinic", endpoint host intake.clinic.example).
 *
 * Signs grants and policies with a key that exists only in this source set, so nothing it issues
 * verifies in any other build: release and Play/F-Droid builds pin the reviewed licensing key and
 * have no binding for [ClinicSyntheticEnvironment]. No network is used.
 *
 * Invitation codes choose the scenario by prefix ([SyntheticClinicCodes]); `healthmd-qa://clinic`
 * ([ClinicQaActivity]) switches the network, refresh denial and export result.
 */
@Singleton
class SyntheticClinicEnvironment @Inject constructor(
    @ApplicationContext context: Context,
    private val history: ExportHistoryRepository,
    private val profiles: ExportProfileRepository,
) : ClinicSyntheticEnvironment {
    private val preferences = context.getSharedPreferences("clinic_qa_synthetic", Context.MODE_PRIVATE)

    var offline: Boolean
        get() = preferences.getBoolean("offline", false)
        set(value) { preferences.edit().putBoolean("offline", value).commit() }
    var denyRefresh: Boolean
        get() = preferences.getBoolean("deny", false)
        set(value) { preferences.edit().putBoolean("deny", value).commit() }
    var exportFails: Boolean
        get() = preferences.getBoolean("exportFails", false)
        set(value) { preferences.edit().putBoolean("exportFails", value).commit() }
    /**
     * How many times the clinic changed its policy (QA op `policy`): each change raises
     * `policyVersion` and moves requests to the clinic's own server ([API]).
     */
    var policyRevision: Int
        get() = preferences.getInt("policyRevision", 0)
        set(value) { preferences.edit().putInt("policyRevision", value).commit() }
    /** The clinic asks this patient for more, stops asking for workouts and suggests 08:00 (QA op `request`). */
    var asksForMore: Boolean
        get() = preferences.getBoolean("asksForMore", false)
        set(value) { preferences.edit().putBoolean("asksForMore", value).commit() }
    /** The clinic's own server does not answer (QA op `network&mode=clinic-offline`). */
    var clinicServerOffline: Boolean
        get() = preferences.getBoolean("clinicServerOffline", false)
        set(value) { preferences.edit().putBoolean("clinicServerOffline", value).commit() }
    /** The last selection the clinic received, for the QA status line. */
    var lastSelection: String?
        get() = preferences.getString("lastSelection", null)
        set(value) { preferences.edit().putString("lastSelection", value).commit() }
    private var scenario: String
        get() = preferences.getString("scenario", SyntheticClinicCodes.EDITABLE).orEmpty()
        set(value) { preferences.edit().putString("scenario", value).commit() }

    fun resetFlags() {
        offline = false; denyRefresh = false; exportFails = false; policyRevision = 0
        asksForMore = false; clinicServerOffline = false; lastSelection = null
        preferences.edit().remove("offlineCodeFailed").remove("serverDownFailed").commit()
    }

    override val configuration = ClinicLicensingConfiguration(BASE_URL, ISSUER, "healthmd-clinic-access",
        mapOf(KEY_ID to Base64.getDecoder().decode(PUBLIC_KEY)))

    override val client: ClinicLicensingAPI = object : ClinicLicensingAPI {
        override suspend fun preview(code: String): ClinicPreviewReply {
            delay(4_000) // Long enough for a test to see the Opening screen.
            return when (val kind = SyntheticClinicCodes.kind(code)) {
                SyntheticClinicCodes.USED -> throw ClinicLicensingException(true, "invitation_used")
                SyntheticClinicCodes.EXPIRED, null -> throw ClinicLicensingException(true, "invitation_unavailable")
                SyntheticClinicCodes.UNREACHABLE -> throw ClinicLicensingException(false)
                SyntheticClinicCodes.NO_POLICY -> ClinicPreviewReply(CLINIC_NAME, System.currentTimeMillis() + DAY)
                else -> ClinicPreviewReply(CLINIC_NAME, System.currentTimeMillis() + DAY, policy(kind), "intake.clinic.example",
                    licensingRequest(kind))
            }
        }

        override suspend fun redeem(code: String, installationID: String, enrollmentSecret: String,
            expectedPolicyVersion: Int?): ClinicLicensingReply {
            delay(400)
            val kind = SyntheticClinicCodes.kind(code)
            // An e2eoffline code loses its first redeem (licensing unreachable); the retry works.
            if (kind == SyntheticClinicCodes.OFFLINE && !preferences.getBoolean("offlineCodeFailed", false)) {
                preferences.edit().putBoolean("offlineCodeFailed", true).commit()
                offline = true
            }
            if (offline) throw ClinicLicensingException(false)
            when (kind) {
                SyntheticClinicCodes.USED, SyntheticClinicCodes.EXPIRED, null ->
                    throw ClinicLicensingException(true, "invitation_unavailable")
                else -> Unit
            }
            val redeemed = if (kind == SyntheticClinicCodes.OFFLINE) SyntheticClinicCodes.EDITABLE else kind
            // The licensing service's 409: the policy changed since the patient's preview; nothing is created.
            if (expectedPolicyVersion != null && kind != SyntheticClinicCodes.NO_POLICY && expectedPolicyVersion != version(redeemed))
                throw ClinicLicensingException(false, "policy_changed", policy(redeemed))
            scenario = redeemed
            return reply(installationID, scenario)
        }

        override suspend fun refresh(token: String, installationID: String): ClinicLicensingReply {
            if (offline) throw ClinicLicensingException(false)
            if (denyRefresh) throw ClinicLicensingException(true, "sponsorship_inactive")
            return reply(installationID, scenario)
        }

        override suspend fun disconnect(token: String, installationID: String) {}

        override suspend fun select(token: String, installationID: String, selection: ClinicSelectionReport) = received(selection)

        override suspend fun clinicRequest(api: String, key: String): ClinicDataRequest {
            if (offline || clinicServerOffline || api != API) throw ClinicLicensingException(false)
            // The first read of an e2eserverdown code fails, so a test sees "Can't read what it asks for".
            if (key == ClinicRequestKey.derive(SyntheticClinicCodes.code(SyntheticClinicCodes.SERVER_DOWN)) &&
                !preferences.getBoolean("serverDownFailed", false)) {
                preferences.edit().putBoolean("serverDownFailed", true).commit()
                throw ClinicLicensingException(false)
            }
            return request(SyntheticClinicCodes.SERVER)
        }

        override suspend fun report(selection: ClinicSelectionReport, api: String, key: String) = received(selection)

        private fun received(selection: ClinicSelectionReport) {
            if (offline || clinicServerOffline) throw ClinicLicensingException(false)
            lastSelection = "revision ${selection.requestRevision}, ${selection.types.size} on, ${selection.declined.size} off, ${selection.sendAt}"
        }
    }

    override val push = object : ClinicSyncPushTransport {
        override val available = true
        override suspend fun token() = "e2e-push-token"
    }

    override val wake = object : ClinicSyncWakeService {
        override suspend fun register(userId: String, fcmToken: String, verificationHash: String, existingWakeId: String?) =
            existingWakeId ?: "e2e-wake-${UUID.randomUUID()}"
        override suspend fun unregister(userId: String, wakeId: String) {}
    }

    override val sender = object : ClinicSyncControlSender {
        override suspend fun send(endpoint: String, body: String) {
            if (offline) throw java.io.IOException("synthetic offline")
        }
    }

    /** Pretends to deliver yesterday and today; records history so "Last sent" updates. No health data leaves. */
    override val exporter = object : ClinicSyncExportLauncher {
        override suspend fun exportClinicProfile(endpoint: String, profileId: String?): ClinicSyncExportResult {
            delay(4_000) // Long enough for a test to see the Sending screen once the notification shade has closed.
            if (offline || exportFails) return ClinicSyncExportResult.FAILED
            // The same profile choice as the real launcher: only the managed profile with a policy (S3).
            val profile = com.healthmd.data.clinicsync.clinicSyncProfile(profiles.getProfiles(), endpoint, profileId)
            if (profileId != null && profile == null) return ClinicSyncExportResult.PROFILE_MISSING
            val today = LocalDate.now()
            history.insertEntry(ExportHistoryEntry(timestamp = System.currentTimeMillis(), source = ExportSource.REMOTE,
                dateRangeStart = today.minusDays(1), dateRangeEnd = today, successCount = 2, totalCount = 2,
                target = ExportTarget.API_ENDPOINT, targetLabel = "intake.clinic.example", profileName = profile?.name))
            return ClinicSyncExportResult.SENT
        }
    }

    private fun reply(installationID: String, kind: String): ClinicLicensingReply {
        val now = System.currentTimeMillis()
        val issued = now - 60_000
        val claims = buildJsonObject {
            put("issuer", ISSUER); put("audience", "healthmd-clinic-access")
            put("installationID", installationID); put("sponsorshipID", "e2e-membership")
            put("clinicID", CLINIC_ID); put("destinationID", "primary"); put("policyVersion", version(kind))
            put("endpoint", ENDPOINT); put("issuedAtMilliseconds", issued); put("expiresAtMilliseconds", issued + 7 * DAY)
        }
        return ClinicLicensingReply(sign("v1", claims.toString()), CLINIC_NAME, "e2e-membership",
            policy = if (kind == SyntheticClinicCodes.NO_POLICY) null else policy(kind), request = licensingRequest(kind))
    }

    private fun usesClinicServer(kind: String) =
        policyRevision > 0 || kind == SyntheticClinicCodes.SERVER || kind == SyntheticClinicCodes.SERVER_DOWN

    private fun licensingRequest(kind: String): ClinicDataRequest? =
        if (kind == SyntheticClinicCodes.NO_POLICY || usesClinicServer(kind)) null else request(kind)

    private fun request(kind: String): ClinicDataRequest {
        if (kind == SyntheticClinicCodes.PRIVATE)
            return ClinicDataRequest(1, listOf("steps", "menstrual_flow", "mindful_minutes", "electrocardiograms"), "07:00")
        val base = listOf("sleep_total", "heart_rate_avg", "android.hrv_rmssd", "steps")
        return if (asksForMore) ClinicDataRequest(2, base + listOf("blood_pressure_systolic", "blood_pressure_diastolic", "walking_heart_rate"), "08:00")
        else ClinicDataRequest(1, base + "workouts", "07:00")
    }

    private fun version(@Suppress("UNUSED_PARAMETER") kind: String) = 1 + policyRevision

    private fun policy(kind: String): String {
        val claims = buildJsonObject {
            put("issuer", ISSUER); put("audience", "healthmd-clinic-policy")
            put("clinicID", CLINIC_ID); put("destinationID", "primary"); put("policyVersion", version(kind))
            put("refreshRequests", true)
            if (usesClinicServer(kind)) put("api", API)
            if (kind == SyntheticClinicCodes.RETURN_LINK) put("returnURL", RETURN_URL)
        }
        return sign("p2", claims.toString())
    }

    private fun sign(version: String, json: String): String {
        val encoder = Base64.getUrlEncoder().withoutPadding()
        val message = "$version.$KEY_ID.${encoder.encodeToString(json.toByteArray())}"
        val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(Base64.getDecoder().decode(PRIVATE_KEY)))
        val der = Signature.getInstance("SHA256withECDSA").run { initSign(key); update(message.toByteArray()); sign() }
        return "$message.${encoder.encodeToString(rawSignature(der))}"
    }

    /** DER ECDSA signature to the raw r||s the verifiers expect. */
    private fun rawSignature(der: ByteArray): ByteArray {
        var index = 2
        fun integer(): ByteArray {
            check(der[index].toInt() == 2)
            val length = der[index + 1].toInt()
            val value = der.copyOfRange(index + 2, index + 2 + length)
            index += 2 + length
            val trimmed = value.dropWhile { it == 0.toByte() }.toByteArray()
            return ByteArray(32 - trimmed.size) + trimmed
        }
        return integer() + integer()
    }

    companion object {
        const val CLINIC_NAME = "Example Clinic"
        const val CLINIC_ID = "example-clinic"
        const val ENDPOINT = "https://intake.clinic.example/healthmd"
        const val API = "https://api.clinic.example/healthmd/"
        const val RETURN_URL = "https://portal.clinic.example/patients"
        const val BASE_URL = "https://licensing.e2e.healthmd.example/"
        const val ISSUER = "https://licensing.e2e.healthmd.example"
        const val KEY_ID = "e2e-synthetic"
        private const val DAY = 24L * 60 * 60 * 1_000
        // Test-only P-256 key for the e2e build. Never trusted by any other build.
        private const val PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjALM3C0R9SFtMbT/zr8/SmDDn5hpvPmBVErXaD3pfsCKY732inzfNWE2PQv24/H893TwCKGJqhmXd6tK/8ibzA=="
        private const val PRIVATE_KEY = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg9fxX2/gwjdCeW67UNtw2gW0zNWG/KpZzs2qm9KxeccahRANCAASMAszcLRH1IW0xtP/Ovz9KYMOfmGm8+YFUStdoPel+wIpjvfaKfN81YTY9C/bj8fz3dPAIoYmqGZd3q0r/yJvM"
    }
}

/** Synthetic invitation codes: `<scenario>_000…` (40 characters, the contract's code grammar). */
object SyntheticClinicCodes {
    const val EDITABLE = "e2eeditable"
    /** Asks for private types, and one no Android phone has. */
    const val PRIVATE = "e2eprivate"
    /** The request is on the clinic's own server. */
    const val SERVER = "e2eserver"
    /** Same, and that server fails the first read. */
    const val SERVER_DOWN = "e2eserverdown"
    const val OFFLINE = "e2eoffline"
    const val USED = "e2eused"
    const val EXPIRED = "e2eexpired"
    const val UNREACHABLE = "e2eunreachable"
    const val NO_POLICY = "e2enopolicy"
    /** Editable policy with a `returnURL` back to the clinic. */
    const val RETURN_LINK = "e2ereturn"
    private val ALL = listOf(EDITABLE, PRIVATE, SERVER, SERVER_DOWN, OFFLINE, USED, EXPIRED, UNREACHABLE, NO_POLICY, RETURN_LINK)

    fun code(kind: String): String = (kind + "_").padEnd(40, '0')
    fun kind(code: String): String? = ALL.firstOrNull { code.startsWith(it + "_") }
}

@Module
@InstallIn(SingletonComponent::class)
abstract class SyntheticClinicModule {
    @Binds
    abstract fun bindSyntheticEnvironment(environment: SyntheticClinicEnvironment): ClinicSyntheticEnvironment
}
