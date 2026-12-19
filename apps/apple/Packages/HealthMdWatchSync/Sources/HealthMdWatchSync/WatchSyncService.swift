import Foundation

public enum WatchSyncPhase: Equatable, Sendable {
    case capturing
    case uploading
}

public enum WatchSyncRunResult: Equatable, Sendable {
    /// The receiver answered 2xx; the pending request was cleared.
    case uploaded(recordCount: Int, failedDateCount: Int, statusCode: Int)
    /// No synced day had data on this Watch. Nothing was sent.
    case nothingToSend(failures: [WatchSyncDayCapture])
    case notConfigured
    /// The Keychain or the pending-request file is unreadable (Watch locked).
    case locked
    /// An earlier unaccepted upload must be retried or discarded first: it targets another
    /// destination, or covers days a new sync would not resend.
    case pendingBlocksNewSync(WatchSyncPendingRequest)
    /// The saved endpoint or token changed since the pending request was frozen; it is not
    /// rerouted. Discard it to continue.
    case destinationChanged(WatchSyncPendingRequest)
    case noPendingRequest
    /// The request could not be saved for retry, so it was not sent.
    case storageUnavailable
    /// Cancelled while capturing; nothing was sent and any earlier pending request is unchanged.
    case cancelledBeforeUpload
    /// Not accepted. The exact request is kept for an explicit retry.
    case failed(WatchSyncUploadOutcome, pending: WatchSyncPendingRequest)
}

/// Manual Watch → API sync: capture recent days on the Watch, build the iPhone-compatible
/// envelope, freeze it, upload it directly. No iPhone involvement at sync time.
public struct WatchSyncService: Sendable {
    public typealias Capture = @Sendable (_ dayStarts: [Date], _ calendar: Calendar) async -> [WatchSyncDayCapture]

    /// Yesterday and today: recent enough that the Watch still holds the samples, and
    /// yesterday's totals are complete.
    public static let defaultDayCount = 2

    let credentials: any WatchSyncCredentialStoring
    let journal: any WatchSyncJournaling
    let transport: any WatchSyncHTTPTransport
    let capture: Capture
    let calendar: Calendar
    let now: @Sendable () -> Date

    public init(
        credentials: any WatchSyncCredentialStoring,
        journal: any WatchSyncJournaling,
        transport: any WatchSyncHTTPTransport,
        calendar: Calendar = .current,
        now: @escaping @Sendable () -> Date = { Date() },
        capture: @escaping Capture
    ) {
        self.credentials = credentials
        self.journal = journal
        self.transport = transport
        self.calendar = calendar
        self.now = now
        self.capture = capture
    }

    public func dayStarts(count: Int = WatchSyncService.defaultDayCount) -> [Date] {
        let today = calendar.startOfDay(for: now())
        return (0..<max(1, count)).reversed().compactMap {
            calendar.date(byAdding: .day, value: -$0, to: today)
        }
    }

    public func syncNow(
        dayCount: Int = WatchSyncService.defaultDayCount,
        progress: @Sendable (WatchSyncPhase) async -> Void = { _ in }
    ) async -> WatchSyncRunResult {
        let destination: WatchSyncDestination
        switch currentDestination() {
        case .success(let value): destination = value
        case .failure(let result): return result
        }

        let starts = dayStarts(count: dayCount)
        let newRangeStart = WatchSyncEnvelopeBuilder.dayString(starts[0], timeZone: calendar.timeZone)
        let existing: WatchSyncPendingRequest?
        do { existing = try journal.load() } catch { return .locked }
        // A new capture supersedes a pending request only when it resends every pending day
        // to the same destination; otherwise the person decides (retry or discard).
        if let existing, !existing.delivered,
           !existing.targets(destination) || existing.dateRangeStart < newRangeStart {
            return .pendingBlocksNewSync(existing)
        }

        await progress(.capturing)
        let days = await capture(starts, calendar)
        if Task.isCancelled { return .cancelledBeforeUpload }

        let outcome: WatchSyncEnvelopeBuilder.Outcome
        do {
            outcome = try WatchSyncEnvelopeBuilder.build(days: days, exportedAt: now())
        } catch {
            return .storageUnavailable
        }
        guard case .envelope(let envelope) = outcome else {
            if case .nothingToSend(let failures) = outcome { return .nothingToSend(failures: failures) }
            return .storageUnavailable
        }

        if let existing, !existing.delivered, !Set(existing.recordDates).isSubset(of: envelope.recordDates) {
            return .pendingBlocksNewSync(existing)
        }

        var pending = WatchSyncPendingRequest(createdAt: now(), envelope: envelope, destination: destination)
        do { try journal.save(pending) } catch { return .storageUnavailable }
        return await send(&pending, to: destination, progress: progress)
    }

    public func retryPending(
        progress: @Sendable (WatchSyncPhase) async -> Void = { _ in }
    ) async -> WatchSyncRunResult {
        let destination: WatchSyncDestination
        switch currentDestination() {
        case .success(let value): destination = value
        case .failure(let result): return result
        }
        let loaded: WatchSyncPendingRequest?
        do { loaded = try journal.load() } catch { return .locked }
        guard var pending = loaded else { return .noPendingRequest }
        if pending.delivered {
            do { try journal.clear() } catch { return .locked }
            return .uploaded(recordCount: pending.recordCount, failedDateCount: pending.failedDateCount, statusCode: 200)
        }
        guard pending.targets(destination) else { return .destinationChanged(pending) }
        return await send(&pending, to: destination, progress: progress)
    }

    public func pendingRequest() throws -> WatchSyncPendingRequest? {
        try journal.load()
    }

    public func discardPending() throws {
        try journal.clear()
    }

    private func send(
        _ pending: inout WatchSyncPendingRequest,
        to destination: WatchSyncDestination,
        progress: @Sendable (WatchSyncPhase) async -> Void
    ) async -> WatchSyncRunResult {
        await progress(.uploading)
        pending.attemptCount += 1
        pending.lastAttemptAt = now()
        do { try journal.save(pending) } catch { return .locked }
        let outcome = await WatchSyncUploader.upload(body: pending.body, to: destination, transport: transport)
        if case .accepted(let status) = outcome {
            do {
                try journal.clear()
            } catch {
                // Accepted but not cleared: record that so Retry never resends accepted data.
                pending.delivered = true
                try? journal.save(pending)
            }
            return .uploaded(recordCount: pending.recordCount, failedDateCount: pending.failedDateCount, statusCode: status)
        }
        return .failed(outcome, pending: pending)
    }

    private enum DestinationLookup {
        case success(WatchSyncDestination)
        case failure(WatchSyncRunResult)
    }

    private func currentDestination() -> DestinationLookup {
        do {
            guard let settings = try credentials.load(),
                  let destination = WatchSyncDestination(settings: settings) else {
                return .failure(.notConfigured)
            }
            return .success(destination)
        } catch WatchSyncCredentialError.locked {
            return .failure(.locked)
        } catch {
            return .failure(.notConfigured)
        }
    }
}
