package com.healthmd.domain.exportengine

import com.healthmd.core.CoreMetricRegistrySnapshot

/** Private input policy identity; never an engine mode or a persisted renderer pin. */
internal const val TYPESCRIPT_API_SHADOW_CANDIDATE = "typescript.android_frozen_v4.api.shadow.v1"

/** Native registry authority for an already-captured destination-neutral API request. */
fun interface TypeScriptApiShadowRegistryProvider {
    fun snapshot(request: FrozenAPIExportRequest): CoreMetricRegistrySnapshot
}

/** Candidate only; no capture, credential, endpoint, upload or durable-job authority. */
fun interface APITypeScriptCandidatePlanner {
    suspend fun plan(request: FrozenAPIExportRequest): ExportArtifactPlan
}

/** Comparison only, after the selected incumbent body has passed precommit validation. */
fun interface APITypeScriptShadowObserver {
    suspend fun observe(request: FrozenAPIExportRequest, incumbentPlan: ExportArtifactPlan)
}

sealed interface TypeScriptApiShadowEvidence {
    val profile: AndroidExportProfile
    val candidateId: String get() = TYPESCRIPT_API_SHADOW_CANDIDATE

    data class Compared(
        override val profile: AndroidExportProfile,
        val comparison: ExportArtifactPlanComparison,
    ) : TypeScriptApiShadowEvidence

    data class Failed(
        override val profile: AndroidExportProfile,
        val reason: TypeScriptDailyShadowFailureReason,
    ) : TypeScriptApiShadowEvidence

    data class Skipped(
        override val profile: AndroidExportProfile,
        val reason: TypeScriptDailyShadowFailureReason = TypeScriptDailyShadowFailureReason.SCOPE_UNSUPPORTED,
    ) : TypeScriptApiShadowEvidence
}

/** Fixed, health-free evidence; the observer cannot select a write plan or upload a body. */
fun interface TypeScriptApiShadowEvidenceSink {
    fun emit(evidence: TypeScriptApiShadowEvidence)
}
