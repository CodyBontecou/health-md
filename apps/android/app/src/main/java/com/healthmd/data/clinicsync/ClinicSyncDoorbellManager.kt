package com.healthmd.data.clinicsync

import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.data.billing.ClinicSponsorshipStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import timber.log.Timber
import java.security.SecureRandom
import javax.inject.Inject
import javax.inject.Singleton

sealed interface ClinicSyncState {
    data object Disabled : ClinicSyncState
    data object Updating : ClinicSyncState
    data object Enabled : ClinicSyncState
    data class Unavailable(val reason: Reason) : ClinicSyncState

    enum class Reason {
        SHARING_REQUIRED, PUSH_UNAVAILABLE, NOTIFICATIONS_DENIED, WAKE_SERVICE, CLINIC_UNREACHABLE, STORAGE,
        /** The clinic's policy does not allow refresh requests (S6). */
        NOT_ALLOWED
    }
}

/**
 * Runs the clinic profile export for yesterday and today; returns whether it succeeded.
 * [profileId] is the clinic-managed profile when the clinic has a policy (revision 2): only that
 * profile is sent, never another one that happens to use the same endpoint (fix spec S3). Null
 * only for a v1 clinic, whose patient-built profile is found by its endpoint.
 */
interface ClinicSyncExportLauncher {
    suspend fun exportClinicProfile(endpoint: String, profileId: String?): ClinicSyncExportResult
}

enum class ClinicSyncExportResult {
    SENT,
    /** The daily data arrived and the lab results did not. */
    SENT_WITHOUT_LABS,
    /** The patient sends only lab results and the phone has none it may send. */
    NO_LAB_RESULTS,
    FAILED,
    PROFILE_MISSING,
}

/**
 * Fixed, localized notifications. The only variable text is the clinic name the licensing service
 * verified with the grant; nothing a clinic sends with a ring (`peerLabel`) is ever shown.
 */
interface ClinicSyncNotifier {
    fun canPostNotifications(): Boolean
    fun postRequest(wakeId: String, clinicName: String?)
    fun postResult(result: ClinicSyncExportResult, clinicName: String?)
    /** The clinic ended access (refresh denied). */
    fun postEnded(clinicName: String) {}
    /** The clinic asks for more or for another time; nothing changes until the patient decides. */
    fun postNewRequest() {}
}

/** Runs [ClinicSyncDoorbellManager.runBackgroundSync] from WorkManager (Android-only background refresh). */
fun interface ClinicBackgroundSyncScheduler {
    fun schedule(wakeId: String)
}

/** A refresh the patient can watch: tapped request or Try again. */
sealed interface ClinicSyncProgress {
    data object Idle : ClinicSyncProgress
    data object Sending : ClinicSyncProgress
    data class Sent(val atMilliseconds: Long) : ClinicSyncProgress
    data class Failed(val result: ClinicSyncExportResult) : ClinicSyncProgress
}

/**
 * Clinic sync requests (clinic-sponsorship contract, "delegated doorbell").
 *
 * When the patient separately allows it, the phone registers a `delegated-sync` doorbell with
 * the wake service and hands its key to the approved clinic endpoint. A ring arrives as an FCM
 * data message; the phone posts a fixed, localized notification, and only the patient's tap
 * runs a clinic export. The wake service never learns about the clinic.
 */
@Singleton
class ClinicSyncDoorbellManager internal constructor(
    private val clinicStatus: () -> ClinicSponsorshipStatus,
    private val storage: ClinicSyncDoorbellStorage,
    private val wake: ClinicSyncWakeService,
    private val sender: ClinicSyncControlSender,
    private val push: ClinicSyncPushTransport,
    private val exporter: ClinicSyncExportLauncher,
    private val notifier: ClinicSyncNotifier,
    private val randomKey: () -> ByteArray = { ByteArray(32).also { SecureRandom().nextBytes(it) } },
    private val backgroundScheduler: ClinicBackgroundSyncScheduler = ClinicBackgroundSyncScheduler { },
    private val clock: () -> Long = System::currentTimeMillis,
    /** Renews a clinic grant that ran out while the phone was off or offline. */
    private val renewClinic: suspend () -> Unit = { },
) {
    @Inject constructor(
        clinic: ClinicSponsorshipManager,
        storage: EncryptedClinicSyncDoorbellStorage,
        wake: OkHttpClinicSyncWakeService,
        sender: APIExportClinicControlSender,
        push: ClinicSyncPushTransport,
        exporter: ClinicSyncExportLauncher,
        notifier: ClinicSyncNotifier,
        background: WorkManagerClinicBackgroundSyncScheduler,
        synthetic: java.util.Optional<com.healthmd.data.billing.ClinicSyntheticEnvironment>,
    ) : this(clinic, storage, wake, sender, push, exporter, notifier, background,
        synthetic.orElse(null)?.takeIf { com.healthmd.BuildConfig.TEST_MODE_AVAILABLE })

    private constructor(
        clinic: ClinicSponsorshipManager,
        storage: ClinicSyncDoorbellStorage,
        wake: ClinicSyncWakeService,
        sender: ClinicSyncControlSender,
        push: ClinicSyncPushTransport,
        exporter: ClinicSyncExportLauncher,
        notifier: ClinicSyncNotifier,
        background: ClinicBackgroundSyncScheduler,
        synthetic: com.healthmd.data.billing.ClinicSyntheticEnvironment?,
    ) : this({ clinic.status.value }, storage, synthetic?.wake ?: wake, synthetic?.sender ?: sender,
        synthetic?.push ?: push, synthetic?.exporter ?: exporter, notifier, backgroundScheduler = background,
        renewClinic = { clinic.refresh() })

    private val mutex = Mutex()
    private val mutableState = MutableStateFlow<ClinicSyncState>(
        if (runCatching { storage.load() }.getOrNull() != null) ClinicSyncState.Enabled else ClinicSyncState.Disabled,
    )
    val state = mutableState.asStateFlow()

    private val mutableProgress = MutableStateFlow<ClinicSyncProgress>(ClinicSyncProgress.Idle)
    /** The latest foreground refresh, for the Sending / Sent / Couldn't send screens. */
    val progress = mutableProgress.asStateFlow()
    private val syncMutex = Mutex()

    val pushAvailable: Boolean get() = push.available

    fun canEnable(status: ClinicSponsorshipStatus = clinicStatus()): Boolean =
        push.available && status.active && status.sharingAuthorized && status.endpoint != null && refreshAllowed(status)

    /** Refresh requests follow the policy (S6); a revision-2 clinic needs a verified one. v1: allowed. */
    private fun refreshAllowed(status: ClinicSponsorshipStatus): Boolean =
        status.policy?.refreshRequests ?: !status.policyIssued

    suspend fun enable() = mutex.withLock {
        if (storage.load() != null) { mutableState.value = ClinicSyncState.Enabled; return@withLock }
        val status = clinicStatus()
        val endpoint = status.endpoint
        if (!status.active || !status.sharingAuthorized || endpoint == null) {
            return@withLock unavailable(ClinicSyncState.Reason.SHARING_REQUIRED)
        }
        if (!refreshAllowed(status)) return@withLock unavailable(ClinicSyncState.Reason.NOT_ALLOWED)
        if (!push.available) return@withLock unavailable(ClinicSyncState.Reason.PUSH_UNAVAILABLE)
        if (!notifier.canPostNotifications()) return@withLock unavailable(ClinicSyncState.Reason.NOTIFICATIONS_DENIED)
        mutableState.value = ClinicSyncState.Updating

        val token = guarded { push.token() } ?: return@withLock unavailable(ClinicSyncState.Reason.PUSH_UNAVAILABLE)
        val key = ClinicSyncDoorbellMessages.base64url(randomKey())
        val wakeId = guarded {
            wake.register(storage.wakeUserId, token, ClinicSyncDoorbellMessages.verificationHash(key), null)
        } ?: return@withLock unavailable(ClinicSyncState.Reason.WAKE_SERVICE)

        if (guarded { sender.send(endpoint, ClinicSyncDoorbellMessages.enroll(wakeId, key)) } == null) {
            // The clinic never received the key: leave no doorbell behind.
            guarded { wake.unregister(storage.wakeUserId, wakeId) }
            return@withLock unavailable(ClinicSyncState.Reason.CLINIC_UNREACHABLE)
        }
        if (guarded { storage.save(ClinicSyncDoorbell(wakeId, key, endpoint, token)) } == null) {
            guarded { wake.unregister(storage.wakeUserId, wakeId) }
            return@withLock unavailable(ClinicSyncState.Reason.STORAGE)
        }
        mutableState.value = ClinicSyncState.Enabled
    }

    suspend fun disable() = mutex.withLock { disableLocked() }

    /** Keeps the doorbell bound to the current clinic consent and FCM token. */
    suspend fun reconcile(status: ClinicSponsorshipStatus = clinicStatus()) = mutex.withLock {
        storage.pendingRevocation?.let { pending ->
            if (guarded { wake.unregister(storage.wakeUserId, pending) } != null) storage.pendingRevocation = null
        }
        val doorbell = runCatching { storage.load() }.getOrNull()
        if (doorbell == null) {
            if (mutableState.value == ClinicSyncState.Enabled) mutableState.value = ClinicSyncState.Disabled
            return@withLock
        }
        // Nothing was revoked: keep the switch on; a ring renews the grant before anything is sent.
        if (status.grantLapsed) return@withLock
        if (!status.active || !status.sharingAuthorized || status.endpoint != doorbell.endpoint ||
            !refreshAllowed(status)
        ) {
            return@withLock disableLocked()
        }
        val token = guarded { push.token() }
        if (token != null && token != doorbell.deviceToken) {
            guarded {
                wake.register(storage.wakeUserId, token, ClinicSyncDoorbellMessages.verificationHash(doorbell.wakeKey),
                    doorbell.wakeId)
                storage.save(doorbell.copy(deviceToken = token))
            } ?: Timber.w("Clinic sync doorbell token rotation failed; retrying later")
        }
        mutableState.value = ClinicSyncState.Enabled
    }

    /**
     * A ring for a doorbell this phone no longer holds is dropped without a notification. When the
     * clinic's policy allows refresh requests (the patient already turned "Allow refresh requests"
     * on to hold a doorbell), the ring sends without a tap (Android only, contract "Fresh data on
     * request"); a v1 clinic without a policy shows the request notification and sends on tap.
     */
    fun onSyncRequestReceived(wakeId: String) {
        if (runCatching { storage.load() }.getOrNull()?.wakeId != wakeId) return
        val status = clinicStatus()
        if (status.grantLapsed && status.policyIssued) return backgroundScheduler.schedule(wakeId)
        // Refresh requests no longer allowed: drop the ring; reconcile removes the doorbell (S6).
        if (!refreshAllowed(status)) return
        if (status.policy?.refreshRequests == true) {
            backgroundScheduler.schedule(wakeId)
        } else {
            notifier.postRequest(wakeId, status.clinicName)
        }
    }

    /** The patient tapped the request notification. */
    suspend fun handleSyncRequestTap(wakeId: String) {
        val doorbell = runCatching { storage.load() }.getOrNull()
        if (doorbell?.wakeId != wakeId) return
        send(doorbell, background = false)
    }

    /** "Try again" after a failed send: the same checks as a tapped request. */
    suspend fun retry() {
        val doorbell = runCatching { storage.load() }.getOrNull() ?: return
        send(doorbell, background = false)
    }

    /** A background ring, re-authorized exactly like a tapped one. */
    suspend fun runBackgroundSync(wakeId: String): ClinicSyncExportResult {
        val doorbell = runCatching { storage.load() }.getOrNull()
        if (doorbell?.wakeId != wakeId) return ClinicSyncExportResult.FAILED
        val status = renewedStatus()
        if (status.grantLapsed) return ClinicSyncExportResult.FAILED.also { notifier.postResult(it, status.clinicName) }
        if (status.policy?.refreshRequests != true) {
            notifier.postRequest(wakeId, status.clinicName)
            return ClinicSyncExportResult.FAILED
        }
        return send(doorbell, background = true)
    }

    fun clearProgress() {
        if (mutableProgress.value !is ClinicSyncProgress.Sending) mutableProgress.value = ClinicSyncProgress.Idle
    }

    private suspend fun send(doorbell: ClinicSyncDoorbell, background: Boolean): ClinicSyncExportResult = syncMutex.withLock {
        if (!background) mutableProgress.value = ClinicSyncProgress.Sending
        val status = renewedStatus()
        // With a policy only the managed profile is sent (S3); a v1 clinic finds its profile by endpoint.
        val revision2 = status.policy != null || status.policyIssued
        val result = if (status.grantLapsed) {
            ClinicSyncExportResult.FAILED
        } else if (!status.active || !status.sharingAuthorized || status.endpoint != doorbell.endpoint ||
            !refreshAllowed(status)) {
            disable()
            ClinicSyncExportResult.FAILED
        } else if (revision2 && status.managedProfileId == null) {
            ClinicSyncExportResult.PROFILE_MISSING
        } else {
            guarded { exporter.exportClinicProfile(doorbell.endpoint, status.managedProfileId.takeIf { revision2 }) }
                ?: ClinicSyncExportResult.FAILED
        }
        notifier.postResult(result, status.clinicName)
        if (!background) {
            mutableProgress.value = if (result == ClinicSyncExportResult.SENT) ClinicSyncProgress.Sent(clock())
            else ClinicSyncProgress.Failed(result)
        }
        result
    }

    private suspend fun renewedStatus(): ClinicSponsorshipStatus {
        if (clinicStatus().grantLapsed) guarded { renewClinic() }
        return clinicStatus()
    }

    private suspend fun disableLocked() {
        val doorbell = runCatching { storage.load() }.getOrNull()
        if (doorbell != null) {
            mutableState.value = ClinicSyncState.Updating
            if (guarded { wake.unregister(storage.wakeUserId, doorbell.wakeId) } == null) {
                storage.pendingRevocation = doorbell.wakeId
            }
            guarded { sender.send(doorbell.endpoint, ClinicSyncDoorbellMessages.revoke(doorbell.wakeId)) }
            storage.clear()
        }
        mutableState.value = ClinicSyncState.Disabled
    }

    private fun unavailable(reason: ClinicSyncState.Reason) {
        mutableState.value = ClinicSyncState.Unavailable(reason)
    }

    private suspend fun <T> guarded(block: suspend () -> T): T? = try {
        block()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        Timber.w("Clinic sync doorbell step failed: %s", error.javaClass.simpleName)
        null
    }
}
