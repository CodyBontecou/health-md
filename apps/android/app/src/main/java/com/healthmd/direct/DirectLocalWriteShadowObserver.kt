package com.healthmd.direct

import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.domain.exportengine.DailyAggregateExportIdSource
import com.healthmd.domain.exportengine.FrozenDailyAggregateExportRequest
import com.healthmd.domain.exportengine.sha256Hex
import com.healthmd.domain.model.WriteMode

/** Direct-only local intent; folder/cloud writers retain their separate historical rules. */
internal enum class DirectLocalShadowWriteMode(val settingsWriteMode: WriteMode) {
    OVERWRITE(WriteMode.OVERWRITE),
    APPEND(WriteMode.APPEND),
    DIRECT_UPDATE(WriteMode.UPDATE);

    fun protocolMode(format: ArtifactFormat): FileWriteMode = when (this) {
        OVERWRITE -> FileWriteMode.OVERWRITE
        APPEND -> FileWriteMode.APPEND
        DIRECT_UPDATE -> if (format == ArtifactFormat.MARKDOWN) FileWriteMode.MERGE_MARKDOWN else FileWriteMode.OVERWRITE
    }
}

/** Explicit local write observation. Default production construction creates neither observer nor shadow IDs. */
internal data class DirectLocalWriteShadowConfiguration(
    val ids: DailyAggregateExportIdSource,
    val observer: DirectLocalWriteShadowObserver,
    val localWriteMode: DirectLocalShadowWriteMode = DirectLocalShadowWriteMode.APPEND,
)

/** Same captured native model in an audited frozen request; no providers, destinations or settings stores. */
internal fun interface DirectLocalWriteShadowObserver {
    suspend fun observe(request: FrozenDailyAggregateExportRequest, incumbent: List<DirectLocalWriteShadowArtifact>)
}

/** Render facts before native staging. Transport UUIDs do not exist yet and are never synthesized here. */
internal class DirectLocalWriteShadowArtifact(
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
