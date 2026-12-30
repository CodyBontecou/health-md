package com.healthmd.data.export

import com.healthmd.domain.model.APIExportEndpoint
import com.healthmd.domain.model.ExportFailureReason
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import javax.inject.Inject
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

interface APIExportUploader {
    suspend fun upload(
        endpointUrl: String,
        payload: String,
        authorizationHeader: String?,
        requestHeaders: List<APIExportRequestHeader>,
    ): APIExportUploadResult
}

data class APIExportUploadResult(
    val statusCode: Int,
    val responseBodyPreview: String? = null,
)

class APIExportClientException(
    val failureReason: ExportFailureReason,
    val retryable: Boolean,
    val statusCode: Int? = null,
    message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

class APIExportClient @Inject constructor(
    private val client: OkHttpClient,
    private val entitlements: com.healthmd.domain.repository.EntitlementRepository,
) : APIExportUploader {
    override suspend fun upload(
        endpointUrl: String,
        payload: String,
        authorizationHeader: String?,
        requestHeaders: List<APIExportRequestHeader>,
    ): APIExportUploadResult = withContext(Dispatchers.IO) {
        val normalized = APIExportEndpoint.normalizedOrNull(endpointUrl)
            ?: throw APIExportClientException(
                failureReason = ExportFailureReason.INVALID_API_ENDPOINT,
                retryable = false,
                message = "Configure a valid HTTP or HTTPS API endpoint before exporting.",
            )

        // Reauthorize the actual network destination for every batch/retry. A navigation or
        // scheduling check is not authority to transmit to an edited or substituted endpoint.
        // A clinic-bound endpoint needs the clinic's grant, consent and sharing whatever the
        // person has purchased, and is never sent as a personal export (fix spec S1).
        val clinicBound = entitlements.isClinicBound(null, normalized)
        val personalAccess = !clinicBound && entitlements.verifyAccess()
        val admitted = if (clinicBound) entitlements.verifyClinicBoundSend(normalized)
        else personalAccess || entitlements.verifyExportAccess(com.healthmd.domain.model.ExportTarget.API_ENDPOINT, normalized)
        if (!admitted) {
            throw APIExportClientException(ExportFailureReason.PAYWALL_REQUIRED, false,
                message = "This destination is not covered by your access.")
        }

        val validatedRequestHeaders = try {
            APIExportHeaders.validate(requestHeaders)
        } catch (error: IllegalArgumentException) {
            throw APIExportClientException(
                failureReason = ExportFailureReason.INVALID_API_ENDPOINT,
                retryable = false,
                message = error.message ?: "Configure valid API request headers before exporting.",
                cause = error,
            )
        }

        val clinicAuthorization = entitlements.clinicUploadAuthorization(normalized)
        val managedClinicEndpoint = clinicBound || clinicAuthorization != null || entitlements.sponsoredEndpoint.value?.let {
            val approved = com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(it)
            approved != null && approved ==
                com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(normalized)
        } == true

        val request = Request.Builder()
            .url(normalized)
            .post(payload.toRequestBody(JSON_MEDIA_TYPE))
            .header("Accept", "application/json")
            .header("User-Agent", "Health.md Android API Export")
            .apply {
                authorizationHeader?.takeIf { personalAccess && !managedClinicEndpoint && it.isNotBlank() }?.let {
                    header("Authorization", it)
                }
                // Custom headers are applied last intentionally. This lets advanced users use an
                // arbitrary Authorization scheme or override defaults such as Accept/User-Agent.
                validatedRequestHeaders.filter { personalAccess && !managedClinicEndpoint }.forEach { configuredHeader ->
                    header(configuredHeader.name, configuredHeader.value)
                }
                clinicAuthorization?.let { header("Authorization", it) }
            }
            .build()

        val deliveryClient = if (personalAccess && !managedClinicEndpoint) client else client.newBuilder()
            .followRedirects(false).followSslRedirects(false).build()
        val call = deliveryClient.newCall(request)
        val response = try {
            // Wire cooperative cancellation to the exact OkHttp call so a user cancellation
            // aborts the in-flight upload immediately instead of waiting for the read timeout.
            suspendCancellableCoroutine<Response> { continuation ->
                continuation.invokeOnCancellation { call.cancel() }
                call.enqueue(object : Callback {
                    override fun onResponse(call: Call, response: Response) {
                        continuation.resume(response)
                    }

                    override fun onFailure(call: Call, error: IOException) {
                        continuation.resumeWithException(error)
                    }
                })
            }
        } catch (error: IOException) {
            kotlin.coroutines.coroutineContext.ensureActive()
            throw APIExportClientException(
                failureReason = ExportFailureReason.NETWORK_ERROR,
                retryable = true,
                message = "Could not reach the API endpoint.",
                cause = error,
            )
        }

        response.use {
            val preview = if (personalAccess && !managedClinicEndpoint) responsePreview(it) else null
            if (!it.isSuccessful) {
                val message = buildString {
                    append("API endpoint returned HTTP ").append(it.code).append('.')
                    preview?.let { body -> append(' ').append(body) }
                }
                throw APIExportClientException(
                    failureReason = ExportFailureReason.API_REJECTED,
                    retryable = it.code == 408 || it.code == 429 || it.code >= 500,
                    statusCode = it.code,
                    message = message,
                )
            }
            APIExportUploadResult(it.code, preview)
        }
    }

    /**
     * Sends a clinic message of its own type to the approved clinic endpoint with the same grant,
     * consent, credential and redirect rejection as clinic uploads. Most carry no health data; the
     * lab results message does, without identity ([com.healthmd.domain.labs.LabResults]). Personal
     * destinations never receive one.
     */
    suspend fun sendClinicControlMessage(
        endpointUrl: String,
        messageType: String,
        body: String,
    ) = withContext(Dispatchers.IO) {
        val canonical = com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(endpointUrl)
        val sponsored = entitlements.sponsoredEndpoint.value?.let {
            com.healthmd.domain.billing.ClinicExportAuthorization.canonicalClinicEndpoint(it)
        }
        if (canonical == null || canonical != sponsored ||
            !entitlements.verifyExportAccess(com.healthmd.domain.model.ExportTarget.API_ENDPOINT, canonical)) {
            throw APIExportClientException(ExportFailureReason.PAYWALL_REQUIRED, false,
                message = "This destination is not an approved clinic endpoint.")
        }
        val request = Request.Builder()
            .url(canonical)
            .post(body.toRequestBody(JSON_MEDIA_TYPE))
            .header("Accept", "application/json")
            .header("User-Agent", "Health.md Android API Export")
            .header("X-HealthMd-Message", messageType)
            .apply { entitlements.clinicUploadAuthorization(canonical)?.let { header("Authorization", it) } }
            .build()
        val call = client.newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(request)
        val response = try {
            suspendCancellableCoroutine<Response> { continuation ->
                continuation.invokeOnCancellation { call.cancel() }
                call.enqueue(object : Callback {
                    override fun onResponse(call: Call, response: Response) = continuation.resume(response)
                    override fun onFailure(call: Call, error: IOException) = continuation.resumeWithException(error)
                })
            }
        } catch (error: IOException) {
            kotlin.coroutines.coroutineContext.ensureActive()
            throw APIExportClientException(ExportFailureReason.NETWORK_ERROR, true,
                message = "Could not reach the clinic endpoint.", cause = error)
        }
        response.use {
            if (!it.isSuccessful) {
                throw APIExportClientException(ExportFailureReason.API_REJECTED,
                    it.code == 408 || it.code == 429 || it.code >= 500, it.code,
                    message = "Clinic endpoint returned HTTP ${it.code}.")
            }
        }
    }

    private fun responsePreview(response: okhttp3.Response): String? {
        val reader = response.body?.charStream() ?: return null
        val buffer = CharArray(MAX_RESPONSE_PREVIEW_CHARS + 1)
        val count = reader.read(buffer)
        if (count <= 0) return null
        val text = String(buffer, 0, count.coerceAtMost(MAX_RESPONSE_PREVIEW_CHARS)).trim()
        if (text.isEmpty()) return null
        return if (count > MAX_RESPONSE_PREVIEW_CHARS) "$text…" else text
    }

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
        private const val MAX_RESPONSE_PREVIEW_CHARS = 500
    }
}
