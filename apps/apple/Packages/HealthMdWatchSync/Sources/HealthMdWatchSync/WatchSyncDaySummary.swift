import Foundation

/// Values one Apple Watch day capture produced, already reduced with the iPhone exporter's
/// daily rules (see `docs/features/watch-api-sync.md`). `nil` means the Watch had no value
/// for that metric on that day; it is omitted from the payload, never sent as zero.
public struct WatchSyncDaySummary: Equatable, Sendable {
    /// Owner date, `yyyy-MM-dd` in `calendarTimeZoneIdentifier`.
    public var date: String
    /// Start of the owner day (used for `failed_date_details`, which carries an instant).
    public var dayStart: Date
    public var calendarTimeZoneIdentifier: String

    public var steps: Int?
    /// Kilocalories.
    public var activeCalories: Double?
    /// Minutes.
    public var exerciseMinutes: Double?
    /// Distinct clock hours with a "stood" stand-hour sample starting in the day.
    public var standHours: Int?
    /// Beats per minute, the most recent sample starting in the day.
    public var restingHeartRate: Double?
    /// SDNN milliseconds, daily average.
    public var hrv: Double?
    /// Oxygen saturation as a fraction (0...1), daily average/minimum/maximum.
    public var bloodOxygenAvg: Double?
    public var bloodOxygenMin: Double?
    public var bloodOxygenMax: Double?

    public init(
        date: String,
        dayStart: Date,
        calendarTimeZoneIdentifier: String,
        steps: Int? = nil,
        activeCalories: Double? = nil,
        exerciseMinutes: Double? = nil,
        standHours: Int? = nil,
        restingHeartRate: Double? = nil,
        hrv: Double? = nil,
        bloodOxygenAvg: Double? = nil,
        bloodOxygenMin: Double? = nil,
        bloodOxygenMax: Double? = nil
    ) {
        self.date = date
        self.dayStart = dayStart
        self.calendarTimeZoneIdentifier = calendarTimeZoneIdentifier
        self.steps = steps
        self.activeCalories = activeCalories
        self.exerciseMinutes = exerciseMinutes
        self.standHours = standHours
        self.restingHeartRate = restingHeartRate
        self.hrv = hrv
        self.bloodOxygenAvg = bloodOxygenAvg
        self.bloodOxygenMin = bloodOxygenMin
        self.bloodOxygenMax = bloodOxygenMax
    }

    public var hasActivity: Bool {
        steps != nil || activeCalories != nil || exerciseMinutes != nil || standHours != nil
    }

    public var hasHeart: Bool { restingHeartRate != nil || hrv != nil }

    public var hasVitals: Bool { bloodOxygenAvg != nil || bloodOxygenMin != nil || bloodOxygenMax != nil }

    public var hasData: Bool { hasActivity || hasHeart || hasVitals }
}

/// The metrics a Watch sync can contain. Anything else (sleep, workouts, samples, the
/// HealthKit record archive) is out of scope and never appears in a Watch payload.
public enum WatchSyncMetric: String, CaseIterable, Sendable {
    case steps
    case activeEnergy = "active_energy"
    case exerciseTime = "exercise_time"
    case standHours = "stand_hours"
    case restingHeartRate = "resting_heart_rate"
    case hrv
    case bloodOxygen = "blood_oxygen"
}

/// Result of capturing one day on the Watch.
public enum WatchSyncDayCapture: Equatable, Sendable {
    /// The day produced at least one value.
    case summary(WatchSyncDaySummary)
    /// The day produced no record. `reason` uses the iPhone `failed_date_details` reasons.
    case failed(date: String, dayStart: Date, reason: WatchSyncFailureReason, details: String)

    public var date: String {
        switch self {
        case .summary(let summary): return summary.date
        case .failed(let date, _, _, _): return date
        }
    }
}

/// Subset of the iPhone `ExportFailureReason` raw values a Watch capture can report.
public enum WatchSyncFailureReason: String, Sendable, Equatable {
    case noHealthData = "no_health_data"
    case healthKitError = "healthkit_error"
    case deviceLocked = "device_locked"
}
