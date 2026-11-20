package com.healthmd.data.export

import com.healthmd.domain.model.ExportPreview
import com.healthmd.domain.model.ExportResult
import com.healthmd.domain.model.ExportSettings
import com.healthmd.domain.model.ExportTarget
import java.time.LocalDate

interface RawSnapshotService {
    suspend fun exportRange(
        startDate: LocalDate,
        endDate: LocalDate,
        settings: ExportSettings,
        target: ExportTarget = settings.exportTarget,
        expectedDestinationFingerprint: String? = null,
        googleDriveDestinationId: String? = null,
        googleDriveProfileId: String? = null,
        googleDriveOperationId: String? = null,
        allowInteractiveRouteConsent: Boolean = false,
    ): ExportResult

    /** Performs the same native source read as an export without writing or uploading a user artifact. */
    suspend fun previewRange(
        startDate: LocalDate,
        endDate: LocalDate,
        settings: ExportSettings,
        allowInteractiveRouteConsent: Boolean = false,
    ): ExportPreview
}
