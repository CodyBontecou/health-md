package com.healthmd.direct

import com.healthmd.rawexport.DirectRawExportStorage
import com.healthmd.rawexport.RawExportResult
import com.healthmd.rawexport.RawHealthRepositoryRegistry
import com.healthmd.rawexport.RawSnapshotExportOrchestrator
import com.healthmd.rawexport.RawSnapshotRequest
import com.healthmd.rawexport.RawSnapshotStatus
import com.healthmd.rawexport.RawSnapshotValidator
import com.healthmd.rawexport.RawValidationOptions
import java.io.File
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class DirectRawSnapshotProducer internal constructor(
    private val repositories: RawHealthRepositoryRegistry,
    private val clock: () -> Instant,
) {
    @Inject
    constructor(repositories: RawHealthRepositoryRegistry) : this(repositories, Instant::now)

    /**
     * Produces a raw snapshot for the direct CLI protocol.
     *
     * Contract decision (#132): this path runs inside a foreground service with no Activity to
     * host Health Connect's `ExerciseRouteRequestContract`, so it never requests per-session
     * exercise route consent. Exercise sessions written by other apps keep their inline
     * `exerciseRouteResult` and export as `route.state=consent_required` with empty locations —
     * the machine-readable truth for non-interactive consumers. A user who grants consent in an
     * interactive in-app export makes the grant persist inside Health Connect, after which this
     * path exports those routes as regular `data` without any protocol change.
     */
    suspend fun produce(
        jobDirectory: File,
        providerId: String,
        request: RawSnapshotRequest,
    ): RawExportResult {
        val repository = requireNotNull(repositories.repositoryFor(providerId)) {
            "The selected provider does not support provider-native raw snapshots."
        }
        val raw = RawSnapshotExportOrchestrator(
            repository = repository,
            storage = DirectRawExportStorage(File(jobDirectory, "raw")),
            spoolRoot = File(jobDirectory, "spool"),
            clock = clock,
        ).export(request)
        require(raw.manifest.status == RawSnapshotStatus.COMPLETE || raw.manifest.status == RawSnapshotStatus.PARTIAL) {
            "The provider did not produce a completed raw snapshot."
        }
        val file = File(raw.finalLocation)
        require(file.isFile) { "The completed raw snapshot is missing." }
        val validation = file.inputStream().buffered().use { input ->
            RawSnapshotValidator().validate(
                input = input,
                format = raw.format,
                options = RawValidationOptions(
                    expectedArtifactChecksumSha256 = raw.artifactChecksumSha256,
                    artifactFileName = file.name,
                ),
            )
        }
        require(validation.valid && validation.artifactChecksumVerified) {
            "The completed raw snapshot did not pass local validation."
        }
        return raw
    }
}
