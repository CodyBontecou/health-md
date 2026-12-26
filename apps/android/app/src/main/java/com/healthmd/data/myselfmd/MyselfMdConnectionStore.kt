package com.healthmd.data.myselfmd

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import dagger.hilt.android.qualifiers.ApplicationContext
import java.time.LocalDate
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** How much history the first run sends ("Also send history"). */
@Serializable
enum class MyselfMdHistoryRange(val lookbackDays: Int?) {
    @SerialName("none") NONE(0),
    @SerialName("month") MONTH(30),
    @SerialName("year") YEAR(365),
    /** Back to the first record. */
    @SerialName("everything") EVERYTHING(null),
}

/** Non-secret facts about one automation's myself.md connection (the credential is kept apart). */
@Serializable
data class MyselfMdConnectionRecord(
    @SerialName("connection_id") val connectionId: String,
    /** Masked email from the server, for the Account row. */
    @SerialName("account_label") val accountLabel: String,
    @SerialName("connected_at") val connectedAtMillis: Long,
    @SerialName("history_range") val historyRange: MyselfMdHistoryRange = MyselfMdHistoryRange.NONE,
    /** Set once the first run has queued the chosen history. */
    @SerialName("history_queued_at") val historyQueuedAtMillis: Long? = null,
    /** Oldest owner date (`YYYY-MM-DD`) of the queued history (`MyselfMdHistory.Plan.from`). */
    @SerialName("history_from") val historyFrom: String? = null,
    /** Newest history owner date still to send; null when history is done. */
    @SerialName("history_next") val historyNext: String? = null,
    /** Set when the server answered 401: the automation shows Signed out. */
    @SerialName("signed_out_at") val signedOutAtMillis: Long? = null,
) {
    val isSignedOut: Boolean get() = signedOutAtMillis != null

    val historyFromDate: LocalDate? get() = MyselfMdHistory.parseOwnerDate(historyFrom)
    val historyNextDate: LocalDate? get() = MyselfMdHistory.parseOwnerDate(historyNext)

    /** Queues the chosen history once: later runs only advance it. */
    fun startingHistory(plan: MyselfMdHistory.Plan?, atMillis: Long): MyselfMdConnectionRecord =
        if (historyQueuedAtMillis != null) this
        else copy(historyQueuedAtMillis = atMillis, historyFrom = plan?.from?.toString(), historyNext = plan?.next?.toString())

    /**
     * Ends history at a day myself.md refused as older than the plan keeps: history now covers
     * only the days after it, and nothing older is queued.
     */
    fun endingHistory(refusedDay: LocalDate): MyselfMdConnectionRecord {
        val after = refusedDay.plusDays(1)
        val from = historyFromDate
        return copy(historyNext = null, historyFrom = if (from != null && after > from) after.toString() else historyFrom)
    }

    /** Moves the history cursor after a day was sent (null: history is done). */
    fun advancingHistory(next: LocalDate?): MyselfMdConnectionRecord = copy(historyNext = next?.toString())
}

/**
 * One myself.md connection per automation (export profile), keyed by the profile id. The upload
 * credential is bound to this app, device and automation, so it is never backed up or shared
 * (backup_rules.xml / data_extraction_rules.xml exclude the file).
 */
interface MyselfMdConnectionStore {
    val records: StateFlow<Map<String, MyselfMdConnectionRecord>>

    /** A random id for this install, sent as the connection's device id. */
    fun deviceId(): String

    fun credential(profileId: String): String?

    fun save(profileId: String, record: MyselfMdConnectionRecord, credential: String)

    fun update(profileId: String, transform: (MyselfMdConnectionRecord) -> MyselfMdConnectionRecord)

    /** Forgets the record and the credential (Stop sending, or the automation was deleted). */
    fun remove(profileId: String)
}

/** Keystore-backed: the whole file is encrypted with an AES-256-GCM master key. */
@Singleton
class EncryptedMyselfMdConnectionStore internal constructor(
    preferencesProvider: () -> SharedPreferences,
) : MyselfMdConnectionStore {
    @Inject
    constructor(@ApplicationContext context: Context) : this({
        val masterKey = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        EncryptedSharedPreferences.create(
            context,
            PREFERENCES_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    })

    private val lock = Any()
    private val preferences: SharedPreferences by lazy(preferencesProvider)
    private val state by lazy { MutableStateFlow(readRecords()) }

    override val records: StateFlow<Map<String, MyselfMdConnectionRecord>> get() = state.asStateFlow()

    override fun deviceId(): String = synchronized(lock) {
        preferences.getString(DEVICE_ID_KEY, null) ?: UUID.randomUUID().toString().also {
            preferences.edit().putString(DEVICE_ID_KEY, it).commit()
        }
    }

    override fun credential(profileId: String): String? = synchronized(lock) {
        preferences.getString(CREDENTIAL_PREFIX + profileId, null)?.takeIf(MyselfMdApiClient::isPlausibleCredential)
    }

    override fun save(profileId: String, record: MyselfMdConnectionRecord, credential: String) {
        require(MyselfMdApiClient.isPlausibleCredential(credential)) { "not an upload credential" }
        synchronized(lock) {
            preferences.edit()
                .putString(RECORD_PREFIX + profileId, json.encodeToString(MyselfMdConnectionRecord.serializer(), record))
                .putString(CREDENTIAL_PREFIX + profileId, credential)
                .commit()
            state.value = readRecords()
        }
    }

    override fun update(profileId: String, transform: (MyselfMdConnectionRecord) -> MyselfMdConnectionRecord) {
        synchronized(lock) {
            val current = state.value[profileId] ?: return
            preferences.edit()
                .putString(RECORD_PREFIX + profileId, json.encodeToString(MyselfMdConnectionRecord.serializer(), transform(current)))
                .commit()
            state.value = readRecords()
        }
    }

    override fun remove(profileId: String) {
        synchronized(lock) {
            preferences.edit().remove(RECORD_PREFIX + profileId).remove(CREDENTIAL_PREFIX + profileId).commit()
            state.value = readRecords()
        }
    }

    private fun readRecords(): Map<String, MyselfMdConnectionRecord> =
        preferences.all.entries
            .filter { it.key.startsWith(RECORD_PREFIX) }
            .mapNotNull { (key, value) ->
                val record = (value as? String)?.let {
                    runCatching { json.decodeFromString(MyselfMdConnectionRecord.serializer(), it) }.getOrNull()
                }
                record?.let { key.removePrefix(RECORD_PREFIX) to it }
            }
            .toMap()

    companion object {
        const val PREFERENCES_NAME = "health_md_myselfmd_connections_v1"
        private const val DEVICE_ID_KEY = "device_id"
        private const val RECORD_PREFIX = "record."
        private const val CREDENTIAL_PREFIX = "credential."
        private val json = Json { ignoreUnknownKeys = true }
    }
}
