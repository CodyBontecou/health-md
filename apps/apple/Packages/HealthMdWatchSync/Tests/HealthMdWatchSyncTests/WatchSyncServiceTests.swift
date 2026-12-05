import XCTest
@testable import HealthMdWatchSync

final class WatchSyncServiceTests: XCTestCase {
    private func makeService(
        credentials: InMemoryWatchSyncCredentialStore = .init(Synthetic.settings),
        journal: InMemoryWatchSyncJournal = .init(),
        transport: RecordingTransport = .init(),
        days: @escaping @Sendable ([Date]) -> [WatchSyncDayCapture] = { starts in
            starts.map { .summary(Synthetic.fullDay(WatchSyncEnvelopeBuilder.dayString($0, timeZone: Synthetic.utc))) }
        }
    ) -> WatchSyncService {
        WatchSyncService(
            credentials: credentials,
            journal: journal,
            transport: transport,
            calendar: Synthetic.calendar,
            now: { Synthetic.now },
            capture: { starts, _ in days(starts) }
        )
    }

    func testCapturesYesterdayAndToday() {
        let service = makeService()
        XCTAssertEqual(
            service.dayStarts().map { WatchSyncEnvelopeBuilder.dayString($0, timeZone: Synthetic.utc) },
            ["2026-03-15", "2026-03-16"]
        )
    }

    func testNotConfiguredSendsNothing() async {
        let transport = RecordingTransport()
        let result = await makeService(credentials: .init(), transport: transport).syncNow()
        XCTAssertEqual(result, .notConfigured)
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testLockedKeychainSendsNothing() async {
        let credentials = InMemoryWatchSyncCredentialStore(Synthetic.settings)
        credentials.loadError = .locked
        let transport = RecordingTransport()
        let result = await makeService(credentials: credentials, transport: transport).syncNow()
        XCTAssertEqual(result, .locked)
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testSuccessfulSyncPostsEnvelopeAndClearsJournal() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(202)])
        let result = await makeService(journal: journal, transport: transport).syncNow()
        XCTAssertEqual(result, .uploaded(recordCount: 2, failedDateCount: 0, statusCode: 202))
        XCTAssertNil(try journal.load())
        let request = try XCTUnwrap(transport.requests.first)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.absoluteString, Synthetic.settings.endpoint)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer synthetic-token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["source"] as? String, "watchos")
    }

    func testNoDataSendsNoRequestAndKeepsNoPending() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport()
        let service = makeService(journal: journal, transport: transport) { starts in
            starts.map {
                .summary(WatchSyncDaySummary(
                    date: WatchSyncEnvelopeBuilder.dayString($0, timeZone: Synthetic.utc),
                    dayStart: $0, calendarTimeZoneIdentifier: "UTC"
                ))
            }
        }
        guard case .nothingToSend(let failures) = await service.syncNow() else { return XCTFail("expected nothing to send") }
        XCTAssertEqual(failures.count, 2)
        XCTAssertTrue(transport.requests.isEmpty)
        XCTAssertNil(try journal.load())
    }

    func testRejectedUploadKeepsFrozenRequestAndRetrySendsIdenticalBytes() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(500), .success(200)])
        let captureCount = Counter()
        let service = makeService(journal: journal, transport: transport) { starts in
            captureCount.increment()
            return starts.map { .summary(Synthetic.fullDay(WatchSyncEnvelopeBuilder.dayString($0, timeZone: Synthetic.utc))) }
        }

        guard case .failed(.rejected(statusCode: 500), let pending) = await service.syncNow() else {
            return XCTFail("expected a rejected upload")
        }
        XCTAssertEqual(pending.attemptCount, 1)
        XCTAssertEqual(try journal.load()?.body, pending.body)

        let retry = await service.retryPending()
        XCTAssertEqual(retry, .uploaded(recordCount: 2, failedDateCount: 0, statusCode: 200))
        XCTAssertEqual(transport.requests.count, 2)
        XCTAssertEqual(transport.requests[0].httpBody, transport.requests[1].httpBody, "Retry must resend the frozen bytes")
        XCTAssertEqual(captureCount.value, 1, "Retry must not recapture HealthKit")
        XCTAssertNil(try journal.load())
    }

    func testOfflineIsRetryable() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.failure(URLError(.notConnectedToInternet))])
        guard case .failed(.offline, _) = await makeService(journal: journal, transport: transport).syncNow() else {
            return XCTFail("expected offline")
        }
        XCTAssertNotNil(try journal.load())
    }

    func testRedirectIsNotSuccess() async {
        let transport = RecordingTransport([.success(302)])
        guard case .failed(.rejected(statusCode: 302), _) = await makeService(transport: transport).syncNow() else {
            return XCTFail("a redirect must not count as delivered")
        }
    }

    func testRetryRefusesChangedDestinationAndSendsNothing() async throws {
        let credentials = InMemoryWatchSyncCredentialStore(Synthetic.settings)
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(503)])
        let service = makeService(credentials: credentials, journal: journal, transport: transport)
        _ = await service.syncNow()

        try credentials.save(.init(endpoint: Synthetic.settings.endpoint, token: "rotated"))
        guard case .destinationChanged = await service.retryPending() else { return XCTFail("expected destinationChanged") }
        XCTAssertEqual(transport.requests.count, 1)
        XCTAssertNotNil(try journal.load(), "The pending request stays until the person discards it")

        try service.discardPending()
        XCTAssertNil(try journal.load())
    }

    func testPendingForOtherDestinationBlocksNewSync() async throws {
        let credentials = InMemoryWatchSyncCredentialStore(Synthetic.settings)
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(500)])
        let service = makeService(credentials: credentials, journal: journal, transport: transport)
        _ = await service.syncNow()
        try credentials.save(.init(endpoint: "https://other.example.invalid/ingest", token: ""))

        guard case .pendingBlocksNewSync = await service.syncNow() else { return XCTFail("expected a block") }
        XCTAssertEqual(transport.requests.count, 1)
    }

    func testPendingForOlderDaysBlocksNewSync() async throws {
        let journal = InMemoryWatchSyncJournal()
        let destination = try XCTUnwrap(WatchSyncDestination(settings: Synthetic.settings))
        let olderEnvelope = WatchSyncEnvelopeBuilder.Envelope(
            body: Data("{}".utf8), dateRangeStart: "2026-03-10", dateRangeEnd: "2026-03-11",
            recordCount: 1, failedDateCount: 0, recordDates: ["2026-03-10"]
        )
        try journal.save(WatchSyncPendingRequest(createdAt: Synthetic.now, envelope: olderEnvelope, destination: destination))
        let transport = RecordingTransport()
        guard case .pendingBlocksNewSync = await makeService(journal: journal, transport: transport).syncNow() else {
            return XCTFail("a new sync must not silently drop days it will not resend")
        }
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testNewSyncSupersedesPendingForSameDaysAndDestination() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(500), .success(200)])
        let service = makeService(journal: journal, transport: transport)
        _ = await service.syncNow()
        let result = await service.syncNow()
        XCTAssertEqual(result, .uploaded(recordCount: 2, failedDateCount: 0, statusCode: 200))
        XCTAssertNil(try journal.load())
    }

    func testPendingDayMissingFromNewCaptureKeepsPending() async throws {
        let journal = InMemoryWatchSyncJournal()
        let transport = RecordingTransport([.success(500), .success(200)])
        _ = await makeService(journal: journal, transport: transport).syncNow()
        let before = try XCTUnwrap(journal.load())
        // Yesterday could not be read this time.
        let service = makeService(journal: journal, transport: transport, days: { starts in
            [.failed(date: "2026-03-15", dayStart: starts[0], reason: .healthKitError, details: "x"),
             .summary(Synthetic.fullDay("2026-03-16"))]
        })
        guard case .pendingBlocksNewSync = await service.syncNow() else { return XCTFail("expected a block") }
        XCTAssertEqual(try journal.load(), before)
        XCTAssertEqual(transport.requests.count, 1)
    }

    func testFailedClearAfterAcceptanceIsNotResent() async throws {
        let journal = InMemoryWatchSyncJournal()
        journal.clearError = CocoaError(.fileWriteNoPermission)
        let transport = RecordingTransport()
        let service = makeService(journal: journal, transport: transport)
        guard case .uploaded = await service.syncNow() else { return XCTFail("2xx is delivered") }
        XCTAssertEqual(try journal.load()?.delivered, true)
        journal.clearError = nil
        guard case .uploaded = await service.retryPending() else { return XCTFail("expected delivered") }
        XCTAssertEqual(transport.requests.count, 1, "accepted data must not be resent")
        XCTAssertNil(try journal.load())
    }

    func testUnsavableRequestIsNotSent() async {
        let journal = InMemoryWatchSyncJournal()
        journal.saveError = CocoaError(.fileWriteNoPermission)
        let transport = RecordingTransport()
        let result = await makeService(journal: journal, transport: transport).syncNow()
        XCTAssertEqual(result, .storageUnavailable)
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testRetryWithoutPendingDoesNothing() async {
        let transport = RecordingTransport()
        let result = await makeService(transport: transport).retryPending()
        XCTAssertEqual(result, .noPendingRequest)
        XCTAssertTrue(transport.requests.isEmpty)
    }

    func testProgressReportsCaptureThenUpload() async {
        let phases = PhaseRecorder()
        _ = await makeService().syncNow(progress: { await phases.append($0) })
        let recorded = await phases.phases
        XCTAssertEqual(recorded, [.capturing, .uploading])
    }

    func testFileJournalRoundTrip() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let journal = FileWatchSyncJournal(directory: directory)
        XCTAssertNil(try journal.load())
        let destination = try XCTUnwrap(WatchSyncDestination(settings: Synthetic.settings))
        let envelope = WatchSyncEnvelopeBuilder.Envelope(
            body: Data("{\"a\":1}".utf8), dateRangeStart: "2026-03-15", dateRangeEnd: "2026-03-16",
            recordCount: 1, failedDateCount: 1
        )
        let pending = WatchSyncPendingRequest(createdAt: Synthetic.now, envelope: envelope, destination: destination)
        try journal.save(pending)
        XCTAssertEqual(try journal.load(), pending)
        XCTAssertTrue(pending.targets(destination))
        try journal.clear()
        XCTAssertNil(try journal.load())
    }

    func testUploadErrorClassification() {
        XCTAssertEqual(WatchSyncUploader.classify(URLError(.timedOut)), .offline)
        XCTAssertEqual(WatchSyncUploader.classify(URLError(.cancelled)), .cancelled)
        XCTAssertEqual(WatchSyncUploader.classify(CancellationError()), .cancelled)
        XCTAssertEqual(WatchSyncUploader.classify(URLError(.badServerResponse)), .transportFailed)
    }
}

actor PhaseRecorder {
    var phases: [WatchSyncPhase] = []
    func append(_ phase: WatchSyncPhase) { phases.append(phase) }
}
