import Foundation
@testable import HealthMdWatchSync

final class RecordingTransport: WatchSyncHTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [URLRequest] = []
    var responses: [Result<Int, Error>]

    init(_ responses: [Result<Int, Error>] = [.success(200)]) {
        self.responses = responses
    }

    var requests: [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return _requests
    }

    func send(_ request: URLRequest) async throws -> Int {
        try record(request).get()
    }

    private func record(_ request: URLRequest) -> Result<Int, Error> {
        lock.lock(); defer { lock.unlock() }
        _requests.append(request)
        return responses.isEmpty ? .success(200) : responses.removeFirst()
    }
}

enum Synthetic {
    static let utc = TimeZone(identifier: "UTC")!

    static var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        return calendar
    }

    /// 2026-03-16T12:00:00Z
    static let now = Date(timeIntervalSince1970: 1_773_662_400)
    static let exportedAt = Date(timeIntervalSince1970: 1_773_662_400)

    static func dayStart(_ day: String) -> Date {
        let formatter = ISO8601DateFormatter()
        return formatter.date(from: "\(day)T00:00:00Z")!
    }

    static func fullDay(_ day: String) -> WatchSyncDaySummary {
        WatchSyncDaySummary(
            date: day,
            dayStart: dayStart(day),
            calendarTimeZoneIdentifier: "UTC",
            steps: 8412,
            activeCalories: 512.5,
            exerciseMinutes: 32,
            standHours: 9,
            restingHeartRate: 54,
            hrv: 48.25,
            bloodOxygenAvg: 0.975,
            bloodOxygenMin: 0.94,
            bloodOxygenMax: 0.99
        )
    }

    static let settings = WatchSyncDestinationSettings(
        endpoint: "https://receiver.example.invalid/healthmd/ingest", token: "synthetic-token"
    )
}

final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var _value = 0
    var value: Int { lock.lock(); defer { lock.unlock() }; return _value }
    func increment() { lock.lock(); _value += 1; lock.unlock() }
}
