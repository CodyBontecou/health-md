package com.healthmd.rawexport

internal fun RawRecord.isInHalfOpenRange(request: RawSnapshotRequest, behavior: RawRangeBehavior): Boolean = when (behavior) {
    RawRangeBehavior.UNBOUNDED_NON_TEMPORAL -> true
    RawRangeBehavior.INSTANT -> {
        val time = requireNotNull(startTime) { "Instant record has no startTime" }
        require(endTime == null) { "Instant record unexpectedly has endTime" }
        time >= request.startTime && time < request.endTime
    }
    RawRangeBehavior.OVERLAP -> {
        val start = requireNotNull(startTime) { "Interval record has no startTime" }
        val end = requireNotNull(endTime) { "Interval record has no endTime" }
        start < request.endTime && end > request.startTime
    }
}

private operator fun RawInstant.compareTo(other: RawInstant): Int =
    compareValuesBy(this, other, RawInstant::epochSecond, RawInstant::nano)
