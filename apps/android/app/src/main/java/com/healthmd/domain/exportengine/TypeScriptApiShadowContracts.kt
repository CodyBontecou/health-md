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
