package com.healthmd.milestones

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import timber.log.Timber

/** Delivers one batch body. Returns the HTTP status, or [NETWORK_FAILURE]. */
interface MilestoneTransport {
    /** True when the batch only goes to the log (debug, e2e and test-mode builds). */
    val logsOnly: Boolean get() = false

    suspend fun post(body: String): Int

    companion object {
        const val NETWORK_FAILURE = -1
    }
}

/**
 * System setting that Firebase Test Lab sets on its devices. Google Play's pre-launch report runs
 * every uploaded build there, so without this check each upload counts as several new installs.
 */
const val TEST_LAB_SETTING = "firebase.test.lab"

fun isTestLabDevice(settingValue: String?): Boolean = settingValue == "true"

/** Asks the website's consent rule for this region. Null when there is no answer. */
fun interface RegionSource {
    suspend fun fetch(): RegionRule?
}

object MilestoneEndpoints {
    const val APP_EVENTS = "https://healthmd.app/_i/v1/app-events"
    const val REGION = "https://healthmd.app/_i/region"
}

/** Production: a plain HTTPS POST. No cookies, identifiers or extra headers. */
class HttpMilestoneTransport(private val client: OkHttpClient, private val url: String = MilestoneEndpoints.APP_EVENTS) : MilestoneTransport {
    override suspend fun post(body: String): Int = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder().url(url).post(body.toRequestBody(JSON)).build()
            client.newCall(request).execute().use { it.code }
        }.getOrElse { MilestoneTransport.NETWORK_FAILURE }
    }

    private companion object {
        val JSON = "application/json".toMediaType()
    }
}

/** Debug, e2e and test mode: never reaches production. The batch is logged and treated as delivered. */
class LoggingMilestoneTransport : MilestoneTransport {
    override val logsOnly: Boolean get() = true

    override suspend fun post(body: String): Int {
        Timber.tag(LOG_TAG).i("Not sent (debug/test build): %s", body)
        return 204
    }

    companion object {
        /** QA greps logcat for this tag. */
        const val LOG_TAG = "AppMilestones"
    }
}

class HttpRegionSource(private val client: OkHttpClient, private val url: String = MilestoneEndpoints.REGION) : RegionSource {
    override suspend fun fetch(): RegionRule? = withContext(Dispatchers.IO) {
        runCatching {
            client.newCall(Request.Builder().url(url).get().build()).execute().use { response ->
                if (!response.isSuccessful) null else RegionRule.parseResponse(response.body?.string().orEmpty())
            }
        }.getOrNull()
    }
}
