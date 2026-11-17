package com.healthmd.direct

import com.healthmd.data.export.ScopedNightPatchInput
import com.healthmd.direct.protocol.ArtifactFormat
import com.healthmd.direct.protocol.FileWriteMode
import com.healthmd.direct.protocol.ScopedDailyNotePolicy
import com.healthmd.domain.exportengine.sha256Hex

/** Explicit internal observation only; the public constructor never installs a candidate. */
internal fun interface DirectScopedNightPatchShadowObserver {
    suspend fun observe(input: ScopedNightPatchInput, incumbent: DirectScopedNightPatchShadowArtifact)
}

/** Before staging: no transport UUID/destination/credentials, and every byte access is a copy. */
internal class DirectScopedNightPatchShadowArtifact(
    val relativePath: String,
    val format: ArtifactFormat,
    val writeMode: FileWriteMode,
    val policy: ScopedDailyNotePolicy,
    bytes: ByteArray,
) {
    private val stored = bytes.copyOf()
    val bytes: ByteArray get() = stored.copyOf()
    val byteCount: ULong = stored.size.toULong()
    val sha256: String = sha256Hex(stored)
}
