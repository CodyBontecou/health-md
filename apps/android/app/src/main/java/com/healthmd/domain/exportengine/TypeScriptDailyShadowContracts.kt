package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot

/** A private candidate identity; never an ExportEngineMode or persisted Rust engine pin. */
internal const val TYPESCRIPT_DAILY_SHADOW_CANDIDATE = "typescript.android_frozen_v4.sdk.shadow.v1"

/** Narrow native host transport. No SDK, destination, credential or durable-job methods. */
interface TypeScriptDailyShadowHostClient : AutoCloseable {
    fun execute(controlJSON: String, chunkBase64: String): String
    fun cancel()
}

fun interface TypeScriptDailyShadowHostFactory {
    fun create(): TypeScriptDailyShadowHostClient
}

/** Registry authority is supplied by the native owner; the candidate cannot choose a replacement. */
fun interface TypeScriptDailyShadowRegistryProvider {
    fun snapshot(request: FrozenDailyAggregateExportRequest): CoreMetricRegistrySnapshot
}

/** Uses only the already-captured request; an implementation cannot recapture health data. */
fun interface DailyAggregateTypeScriptCandidatePlanner {
    suspend fun plan(request: FrozenDailyAggregateExportRequest): ExportArtifactPlan
}

/** Optional comparison after incumbent planning. Its result never selects the returned write plan. */
fun interface DailyAggregateTypeScriptShadowObserver {
    suspend fun observe(request: FrozenDailyAggregateExportRequest, incumbentPlan: ExportArtifactPlan)
}

enum class TypeScriptDailyShadowFailureReason {
    SCOPE_UNSUPPORTED,
    HOST_UNAVAILABLE,
    INPUT_TOO_LARGE,
    INVALID_RESPONSE,
    INVALID_PLAN,
    DOMAIN_REJECTED,
}

/** Fixed health-free reason only; original payloads, paths and parser diagnostics never escape. */
class TypeScriptDailyShadowException(val reason: TypeScriptDailyShadowFailureReason) :
    IllegalStateException("typescript daily shadow failed")

sealed interface TypeScriptDailyShadowEvidence {
    val profile: AndroidExportProfile
    val candidateId: String get() = TYPESCRIPT_DAILY_SHADOW_CANDIDATE

    data class Compared(
        override val profile: AndroidExportProfile,
        val comparison: ExportArtifactPlanComparison,
    ) : TypeScriptDailyShadowEvidence

    data class Failed(
        override val profile: AndroidExportProfile,
        val reason: TypeScriptDailyShadowFailureReason,
    ) : TypeScriptDailyShadowEvidence

    data class Skipped(
        override val profile: AndroidExportProfile,
        val reason: TypeScriptDailyShadowFailureReason = TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED,
    ) : TypeScriptDailyShadowEvidence
}

fun interface TypeScriptDailyShadowEvidenceSink {
    fun emit(evidence: TypeScriptDailyShadowEvidence)
}
