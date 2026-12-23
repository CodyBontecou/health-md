package com.healthmd.data.myselfmd

import android.os.Build
import com.healthmd.BuildConfig
import com.healthmd.domain.repository.PurchaseRepository
import com.healthmd.domain.repository.StoreUnavailableException
import com.healthmd.testing.MyselfMdTestServer
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Hands the sign-in page to the screen that can open it (a Custom Tab needs an Activity) and
 * waits for `healthmd://myself-md/oauth`, which [com.healthmd.presentation.oauth.MyselfMdOAuthRedirectActivity]
 * delivers. iOS uses ASWebAuthenticationSession for the same step.
 */
@Singleton
class MyselfMdAuthorizationBroker @Inject constructor() {
    private val requests = MutableSharedFlow<String>(extraBufferCapacity = 1)

    /** Sign-in pages to open, in a Custom Tab, by the connect sheet. */
    val launches: SharedFlow<String> = requests.asSharedFlow()

    @Volatile
    private var pending: CompletableDeferred<String>? = null

    val isWaiting: Boolean get() = pending?.isActive == true

    /** Opens [url] and returns the redirect URI; throws [MyselfMdApiException.Cancelled] if closed. */
    suspend fun authorize(url: String): String {
        val deferred = CompletableDeferred<String>()
        pending?.completeExceptionally(MyselfMdApiException.Cancelled())
        pending = deferred
        try {
            // Nothing can open the page (no connect sheet on screen): fail instead of waiting.
            if (requests.subscriptionCount.value == 0) throw MyselfMdApiException.SignInFailed()
            requests.emit(url)
            return deferred.await()
        } finally {
            if (pending === deferred) pending = null
        }
    }

    /** The redirect arrived. False when no sign-in was waiting (a stale or foreign redirect). */
    fun complete(callback: String): Boolean = pending?.complete(callback) == true

    /** The sign-in page was closed, or could not be opened. */
    fun fail(error: MyselfMdApiException = MyselfMdApiException.Cancelled()) {
        pending?.completeExceptionally(error)
    }
}

/**
 * "Connect to myself.md" for one automation, as the iOS `MyselfMdConnector`: check the purchase,
 * sign in, create the connection and keep only its upload credential.
 */
@Singleton
class MyselfMdConnector @Inject constructor(
    private val store: MyselfMdConnectionStore,
    private val api: MyselfMdApiClient,
    private val oauth: MyselfMdOAuthClient,
    private val broker: MyselfMdAuthorizationBroker,
    private val purchases: PurchaseRepository,
) {
    /** Test seams: production myself.md, and a release build. */
    internal var usesProductionServer: () -> Boolean = { MyselfMdService.usesProductionServer }
    internal var isReleaseBuild: Boolean = BuildConfig.BUILD_TYPE == "release"

    suspend fun connect(
        profileId: String,
        profileName: String,
        scheduleDescription: String,
        nowMillis: Long = System.currentTimeMillis(),
    ): MyselfMdConnection {
        // Check the purchase first so someone without a plan never sees a sign-in page.
        val proof = purchaseProof()
        val endpoints = oauth.endpoints()
        val request = MyselfMdAuthorizationRequest.make(
            endpoints.authorization,
            // Staging has no Google sign-in: show its chooser (with Reviewer sign-in) instead.
            providerHint = MyselfMdService.GOOGLE_PROVIDER_HINT.takeIf { usesProductionServer() },
        )
        val callback = if (MyselfMdTestServer.answersLocally) {
            MyselfMdTestServer.syntheticCallback(request.state)
        } else {
            broker.authorize(request.authorizationUrl.toString())
        }
        val code = request.code(callback)
        val accessToken = oauth.accessToken(code, request.codeVerifier, endpoints.token)
        val connection = api.connect(
            MyselfMdConnectRequest(
                deviceId = store.deviceId(),
                deviceName = deviceName(),
                profileId = profileId,
                profileName = profileName.take(80),
                schedule = scheduleDescription.take(120),
                purchase = proof,
            ),
            accessToken,
        )
        // Signing in again keeps the chosen history and how far it got.
        val previous = store.records.value[profileId]
        store.save(
            profileId,
            MyselfMdConnectionRecord(
                connectionId = connection.connectionId,
                accountLabel = connection.status.account.email
                    ?: connection.status.account.displayName.orEmpty(),
                connectedAtMillis = nowMillis,
                historyRange = previous?.historyRange ?: MyselfMdHistoryRange.NONE,
                historyQueuedAtMillis = previous?.historyQueuedAtMillis,
                historyFrom = previous?.historyFrom,
                historyNext = previous?.historyNext,
            ),
            connection.uploadCredential,
        )
        return connection
    }

    /**
     * Stop sending: forgets the connection on this device at once, then revokes the credential on
     * myself.md (best effort). Data already sent stays there; Recent runs stay too.
     */
    suspend fun disconnect(profileId: String) {
        val credential = store.credential(profileId)
        store.remove(profileId)
        if (credential != null) runCatching { api.disconnect(credential) }
    }

    private suspend fun purchaseProof(): MyselfMdPurchaseProof = when {
        MyselfMdTestServer.answersLocally -> MyselfMdPurchaseProof.GooglePlay("health_md_premium_yearly", "synthetic-token")
        // Debug and e2e builds pointed at staging: it can't verify Play purchases and takes a
        // test purchase of the app's product instead. Release builds always use production.
        !usesProductionServer() && !isReleaseBuild ->
            MyselfMdPurchaseProof.Test(MyselfMdPurchaseProof.TEST_PRODUCT_ID, reference = "healthmd-android-debug")
        else -> {
            val proof = try {
                purchases.cloudPurchaseProof()
            } catch (_: StoreUnavailableException) {
                throw MyselfMdApiException.StoreUnavailable()
            }
            proof?.let(MyselfMdPurchaseProof::from) ?: throw MyselfMdApiException.PurchaseRequired()
        }
    }

    private fun deviceName(): String = (Build.MODEL ?: "Android").take(64)
}
