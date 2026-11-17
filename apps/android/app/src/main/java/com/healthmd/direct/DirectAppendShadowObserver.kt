package com.healthmd.direct

import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.sha256Hex

/** Internal opt-in only. Default production construction creates neither observer nor shadow IDs. */
internal data class DirectAppendShadowConfiguration(
    val ids: DailyAggregateExportIdSource,
    val observer: DirectAppendShadowObserver,
)

/** Same captured native model in an audited frozen request; no providers, destinations or settings stores. */
internal fun interface DirectAppendShadowObserver {
    suspend fun observe(request: FrozenDailyAggregateExportRequest, incumbent: List<DirectAppendShadowArtifact>)
}

/** Render facts before native staging. Transport UUIDs do not exist yet and are never synthesized here. */
internal class DirectAppendShadowArtifact(
    val relativePath: String,
    val format: ArtifactFormat,
    val writeMode: FileWriteMode,
    bytes: ByteArray,
) {
    private val storedBytes = bytes.copyOf()
    val bytes: ByteArray get() = storedBytes.copyOf()
    val byteCount: ULong = storedBytes.size.toULong()
    val sha256: String = sha256Hex(storedBytes)
}
