package com.healthmd.domain.labs

/** Reads the phone's laboratory results and no other medical category. */
fun interface LabRecordsSource {
    suspend fun read(): LabRecordsRead
}

sealed interface LabRecordsRead {
    /** Everything the phone holds and may read; may be empty. */
    class Records(val records: List<LabRecord>) : LabRecordsRead
    /** This phone has no medical records support, or the person has not allowed reading lab results. */
    data object Unavailable : LabRecordsRead
    /** Allowed, but the read did not complete. */
    data object Failed : LabRecordsRead
}
