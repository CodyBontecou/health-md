package com.healthmd.data.billing

import com.healthmd.domain.billing.PlaySubscriptionCanceller
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import timber.log.Timber

/**
 * Asks myself.md, which holds the Play Developer API service account, to stop a subscription
 * from renewing after the same person bought Lifetime (`purchases.subscriptionsv2.cancel`, not
 * revoke: the paid period stays). Both purchase tokens are sent so the server can confirm the
 * Lifetime purchase before cancelling; neither is ever logged. Only a `{"cancelled":true}` 200 is
 * success; anything else returns false and the in-app prompt to cancel in Google Play remains.
 */
class PlaySubscriptionCancelApi(
    client: OkHttpClient = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build(),
    private val origin: HttpUrl = "https://myself.md/".toHttpUrl(),
) : PlaySubscriptionCanceller {
    private val http = client.newBuilder().followRedirects(false).followSslRedirects(false).build()

    init {
        require(origin.isHttps && origin.encodedPath == "/" && origin.query == null && origin.fragment == null)
    }

    override suspend fun cancel(subscriptionToken: String, lifetimePurchaseToken: String): Boolean {
        if (subscriptionToken.isBlank() || subscriptionToken.length > MAX_TOKEN) return false
        if (lifetimePurchaseToken.isBlank() || lifetimePurchaseToken.length > MAX_TOKEN) return false
        return try {
            withContext(Dispatchers.IO) { request(subscriptionToken, lifetimePurchaseToken) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            Timber.w("Subscription cancel unavailable: %s", error.javaClass.simpleName)
            false
        }
    }

    private suspend fun request(subscriptionToken: String, lifetimePurchaseToken: String): Boolean {
        val payload = buildJsonObject {
            put("purchaseToken", subscriptionToken)
            put("lifetimePurchaseToken", lifetimePurchaseToken)
        }
        val request = Request.Builder().url(origin.resolve(PATH)!!)
            .post(payload.toString().toRequestBody("application/json".toMediaType())).build()
        val call = http.newCall(request)
        val response = suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(e)
                }
                override fun onResponse(call: Call, response: Response) {
                    continuation.resume(response) { _, value, _ -> value.close() }
                }
            })
        }
        return response.use {
            if (it.request.url != request.url || it.code != 200) return@use false
            val source = it.body?.source() ?: return@use false
            source.request(MAX_RESPONSE + 1L)
            if (source.buffer.size > MAX_RESPONSE) return@use false
            parse(source.readUtf8())
        }
    }

    internal fun parse(body: String): Boolean {
        val json = runCatching { Json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return false
        return (json["cancelled"] as? JsonPrimitive)?.booleanOrNull == true
    }

    private companion object {
        const val PATH = "api/health-md/play-subscription/cancel"
        const val MAX_TOKEN = 30_000
        const val MAX_RESPONSE = 1_000
    }
}
