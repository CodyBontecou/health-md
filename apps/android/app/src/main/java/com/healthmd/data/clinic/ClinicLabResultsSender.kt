package com.healthmd.data.clinic

import com.healthmd.data.export.APIExportClient
import com.healthmd.domain.labs.LabRecordsRead
import com.healthmd.domain.labs.LabRecordsSource
import com.healthmd.domain.labs.LabResults
import java.time.Instant
import java.time.ZoneId
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import timber.log.Timber

enum class ClinicLabOutcome { SENT, NOTHING_TO_SEND, FAILED }

/**
 * Sends lab results to the clinic as their own message (daily-connection contract, "Lab results"):
 * the last 90 days, without identity. The caller checks that the patient chose them; the client
 * checks the grant, consent and endpoint like an upload. Never retried by itself: the next send
 * carries the same window.
 */
class ClinicLabResultsSender internal constructor(
    private val source: LabRecordsSource,
    private val deliver: suspend (endpoint: String, body: String) -> Unit,
    private val clock: () -> Instant = Instant::now,
    private val zone: () -> ZoneId = ZoneId::systemDefault,
) {
    @Inject constructor(source: LabRecordsSource, client: APIExportClient) : this(source,
        { endpoint, body -> client.sendClinicControlMessage(endpoint, LabResults.MESSAGE_TYPE, body) })

    suspend fun send(endpoint: String): ClinicLabOutcome = try {
        when (val read = source.read()) {
            LabRecordsRead.Failed -> ClinicLabOutcome.FAILED
            LabRecordsRead.Unavailable, LabRecordsRead.NotAllowed -> ClinicLabOutcome.NOTHING_TO_SEND
            is LabRecordsRead.Records -> {
                val now = clock()
                val zone = zone()
                val body = LabResults.message(LabResults.normalize(read.records, now.atZone(zone).toLocalDate(), zone), now)
                if (body == null) ClinicLabOutcome.NOTHING_TO_SEND
                else { deliver(endpoint, body); ClinicLabOutcome.SENT }
            }
        }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (error: Exception) {
        Timber.w("Clinic lab results not sent: %s", error.javaClass.simpleName)
        ClinicLabOutcome.FAILED
    }
}
