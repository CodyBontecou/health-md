package com.healthmd.presentation.schedule.myselfmd

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.data.automationrun.AutomationRunRepository
import com.healthmd.data.myselfmd.MyselfMdApiException
import com.healthmd.data.myselfmd.MyselfMdAuthorizationBroker
import com.healthmd.data.myselfmd.MyselfMdConnectionRecord
import com.healthmd.data.myselfmd.MyselfMdConnectionStore
import com.healthmd.data.myselfmd.MyselfMdConnector
import com.healthmd.data.myselfmd.MyselfMdHistoryRange
import com.healthmd.data.scheduler.ScheduledProfileEntryStore
import com.healthmd.domain.automationrun.AutomationRun
import com.healthmd.domain.distribution.DistributionPolicy
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.presentation.schedule.cadenceSummary
import com.healthmd.testing.TestMode
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Why connecting stopped, shown in the connect sheet's banner. Health-free. */
enum class MyselfMdConnectError { SIGN_IN_FAILED, PURCHASE_REQUIRED, CONSENT_REQUIRED, STORE_UNAVAILABLE, INVALID_RESPONSE, NETWORK }

data class MyselfMdConnectState(
    val profileId: String? = null,
    val isConnecting: Boolean = false,
    val error: MyselfMdConnectError? = null,
    /** Set once the connection is saved, so the sheet can close. */
    val connected: Boolean = false,
)

/**
 * The myself.md destination's screen state (iOS `GlassMyselfMdConnectSheet`,
 * `GlassMyselfMdOutputSection`, `AutomationRecentRunsSection`): connections, connecting, Stop
 * sending and Recent runs. Only Play offers it; F-Droid hides myself.md entirely.
 */
@HiltViewModel
class MyselfMdViewModel @Inject constructor(
    private val store: MyselfMdConnectionStore,
    private val connector: MyselfMdConnector,
    private val broker: MyselfMdAuthorizationBroker,
    private val runs: AutomationRunRepository,
    private val entries: ScheduledProfileEntryStore,
    private val entitlements: EntitlementRepository,
    distributionPolicy: DistributionPolicy,
) : ViewModel() {
    /** False on F-Droid, which doesn't offer myself.md. */
    val isAvailable: Boolean = distributionPolicy.purchasesAvailable

    val records: StateFlow<Map<String, MyselfMdConnectionRecord>> = store.records

    val isUnlocked: StateFlow<Boolean> = entitlements.isUnlocked

    /** The paid plan myself.md needs (the test mode unlock counts in the e2e build). */
    val hasPaidAccess: Boolean get() = isUnlocked.value || TestMode.scenario?.purchaseUnlocked == true

    /** Sign-in pages for the connect sheet to open in a Custom Tab. */
    val authorizationLaunches: SharedFlow<String> = broker.launches

    private val _connect = MutableStateFlow(MyselfMdConnectState())
    val connect: StateFlow<MyselfMdConnectState> = _connect.asStateFlow()
    private var connectJob: Job? = null

    fun recentRuns(profileId: String): Flow<List<AutomationRun>> = runs.recent(profileId, RECENT_RUNS)

    fun connect(profileId: String, profileName: String) {
        if (connectJob?.isActive == true) return
        _connect.value = MyselfMdConnectState(profileId = profileId, isConnecting = true)
        connectJob = viewModelScope.launch {
            val error = try {
                val schedule = entries.entry(profileId)?.takeIf { it.isEnabled }?.let { cadenceSummary(it) } ?: "On demand"
                connector.connect(profileId, profileName, schedule)
                null
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: MyselfMdApiException.Cancelled) {
                _connect.update { it.copy(isConnecting = false) }
                return@launch
            } catch (_: MyselfMdApiException.PurchaseRequired) {
                MyselfMdConnectError.PURCHASE_REQUIRED
            } catch (_: MyselfMdApiException.ConsentRequired) {
                MyselfMdConnectError.CONSENT_REQUIRED
            } catch (_: MyselfMdApiException.SignInFailed) {
                MyselfMdConnectError.SIGN_IN_FAILED
            } catch (_: MyselfMdApiException.StoreUnavailable) {
                MyselfMdConnectError.STORE_UNAVAILABLE
            } catch (_: MyselfMdApiException.InvalidResponse) {
                MyselfMdConnectError.INVALID_RESPONSE
            } catch (_: Exception) {
                MyselfMdConnectError.NETWORK
            }
            _connect.value = MyselfMdConnectState(
                profileId = profileId,
                isConnecting = false,
                error = error,
                connected = error == null,
            )
        }
    }

    /** The Custom Tab closed (or couldn't open) without a redirect. */
    fun signInPageClosed() {
        if (broker.isWaiting) broker.fail()
    }

    /** The sheet closed: stop an unfinished sign-in and forget its state. */
    fun dismissConnect() {
        if (broker.isWaiting) broker.fail()
        connectJob?.cancel()
        _connect.value = MyselfMdConnectState()
    }

    /** "Also send history": changeable until the first run plans it. */
    fun setHistoryRange(profileId: String, range: MyselfMdHistoryRange) {
        store.update(profileId) { if (it.historyQueuedAtMillis == null) it.copy(historyRange = range) else it }
    }

    /** Stop sending: revokes this automation's upload credential; data on myself.md stays. */
    fun stopSending(profileId: String) {
        // Finishes even if the screen closes right away.
        viewModelScope.launch { withContext(NonCancellable) { connector.disconnect(profileId) } }
    }

    companion object {
        /** As on iOS: the five newest runs. */
        const val RECENT_RUNS = 5
    }
}
