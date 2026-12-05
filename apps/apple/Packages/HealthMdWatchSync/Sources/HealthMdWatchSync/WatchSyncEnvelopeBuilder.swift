import Foundation

/// Builds the same `healthmd.api_export` v1 envelope the iPhone API Endpoint export sends,
/// with `source: "watchos"` and Summary `healthmd.health_data` v8 daily records that contain
/// only the Watch metrics in `WatchSyncMetric`.
///
/// The daily record shape is pinned against the iPhone `JSONExporter` by
/// `HealthMdTests/Export/WatchSyncRecordParityTests.swift`; change both together.
public enum WatchSyncEnvelopeBuilder {
    public static let envelopeSchema = "healthmd.api_export"
    public static let envelopeSchemaVersion = 1
    public static let dailyRecordSchema = "healthmd.health_data"
    public static let dailyRecordSchemaVersion = 8
    public static let source = "watchos"

    public struct Envelope: Equatable, Sendable {
        public let body: Data
        public let dateRangeStart: String
        public let dateRangeEnd: String
        public let recordCount: Int
        public let failedDateCount: Int
        /// Dates that have a record in `body`.
        public var recordDates: [String] = []
    }

    public enum Outcome: Equatable, Sendable {
        /// At least one day produced a record: send `envelope`.
        case envelope(Envelope)
        /// No day produced a record. Like the iPhone, nothing is sent.
        case nothingToSend(failures: [WatchSyncDayCapture])
    }

    public enum BuildError: Error, Equatable {
        case noDays
        case invalidValue
    }

    /// - Parameter days: captures in date order (oldest first).
    public static func build(days: [WatchSyncDayCapture], exportedAt: Date) throws -> Outcome {
        guard let first = days.first, let last = days.last else { throw BuildError.noDays }

        var records: [[String: Any]] = []
        var failures: [[String: Any]] = []
        var failedCaptures: [WatchSyncDayCapture] = []
        for day in days {
            switch day {
            case .summary(let summary) where summary.hasData:
                records.append(try dailyRecord(summary))
            case .summary(let summary):
                let failure = WatchSyncDayCapture.failed(
                    date: summary.date,
                    dayStart: summary.dayStart,
                    reason: .noHealthData,
                    details: "Apple Watch had no data for the synced metrics on this day."
                )
                failures.append(failedDateDetail(failure))
                failedCaptures.append(failure)
            case .failed:
                failures.append(failedDateDetail(day))
                failedCaptures.append(day)
            }
        }

        guard !records.isEmpty else { return .nothingToSend(failures: failedCaptures) }

        let envelope: [String: Any] = [
            "schema": envelopeSchema,
            "schema_version": envelopeSchemaVersion,
            "daily_record_schema": dailyRecordSchema,
            "daily_record_schema_version": dailyRecordSchemaVersion,
            "exported_at": timestampString(exportedAt),
            "source": source,
            "date_range": ["start": first.date, "end": last.date],
            "record_count": records.count,
            "records": records,
            "failed_date_details": failures
        ]
        guard JSONSerialization.isValidJSONObject(envelope) else { throw BuildError.invalidValue }
        let body = try JSONSerialization.data(
            withJSONObject: envelope,
            options: [.sortedKeys, .withoutEscapingSlashes]
        )
        return .envelope(Envelope(
            body: body,
            dateRangeStart: first.date,
            dateRangeEnd: last.date,
            recordCount: records.count,
            failedDateCount: failures.count,
            recordDates: records.compactMap { $0["date"] as? String }
        ))
    }

    /// One Summary `healthmd.health_data` v8 record, keyed exactly like the iPhone exporter.
    public static func dailyRecord(_ summary: WatchSyncDaySummary) throws -> [String: Any] {
        var units: [String: String] = [:]
        var record: [String: Any] = [
            "schema": dailyRecordSchema,
            "schema_version": dailyRecordSchemaVersion,
            "date": summary.date,
            "type": "health-data",
            "time_context": [
                "calendar_timezone": summary.calendarTimeZoneIdentifier,
                "timestamp_timezone": "UTC"
            ],
            "unit_system": "metric",
            "raw_capture_status": "not_requested"
        ]

        func checked(_ value: Double) throws -> Double {
            guard value.isFinite else { throw BuildError.invalidValue }
            return value
        }

        if summary.hasActivity {
            var activity: [String: Any] = [:]
            if let steps = summary.steps {
                activity["steps"] = steps
                units["steps"] = "steps"
            }
            if let calories = summary.activeCalories {
                activity["activeCalories"] = try checked(calories)
                units["active_calories"] = "kcal"
            }
            if let exercise = summary.exerciseMinutes {
                activity["exerciseMinutes"] = try checked(exercise)
                units["exercise_minutes"] = "min"
            }
            if let standHours = summary.standHours {
                activity["standHours"] = standHours
                units["stand_hours"] = "hours"
            }
            record["activity"] = activity
        }

        if summary.hasHeart {
            var heart: [String: Any] = [:]
            if let resting = summary.restingHeartRate {
                heart["restingHeartRate"] = try checked(resting)
                units["resting_heart_rate"] = "bpm"
            }
            if let hrv = summary.hrv {
                heart["hrv"] = try checked(hrv)
                units["hrv_ms"] = "ms"
            }
            record["heart"] = heart
        }

        if summary.hasVitals {
            var vitals: [String: Any] = [:]
            if let average = summary.bloodOxygenAvg {
                let value = try checked(average)
                vitals["bloodOxygenAvg"] = value
                vitals["bloodOxygen"] = value
                vitals["bloodOxygenPercent"] = value * 100
                units["blood_oxygen"] = "percent"
                units["blood_oxygen_avg"] = "percent"
            }
            if let minimum = summary.bloodOxygenMin {
                let value = try checked(minimum)
                vitals["bloodOxygenMin"] = value
                vitals["bloodOxygenMinPercent"] = value * 100
                units["blood_oxygen_min"] = "percent"
            }
            if let maximum = summary.bloodOxygenMax {
                let value = try checked(maximum)
                vitals["bloodOxygenMax"] = value
                vitals["bloodOxygenMaxPercent"] = value * 100
                units["blood_oxygen_max"] = "percent"
            }
            record["vitals"] = vitals
        }

        record["units"] = units
        return record
    }

    /// Same members and encoding as the iPhone `FailedDateDetail` (JSONEncoder `.iso8601`).
    static func failedDateDetail(_ capture: WatchSyncDayCapture) -> [String: Any] {
        guard case .failed(_, let dayStart, let reason, let details) = capture else { return [:] }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return [
            "date": formatter.string(from: dayStart),
            "reason": reason.rawValue,
            "errorDetails": details
        ]
    }

    static func timestampString(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    /// `yyyy-MM-dd` in `timeZone`, matching the iPhone `APIExportClient.dayString`.
    public static func dayString(_ date: Date, timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}
