import XCTest
@testable import HealthMd

#if os(macOS)
import Network
#endif

final class CLIRawControlSafetyTests: XCTestCase {
    func testStrictRequestAndCapabilitiesRoundTripWithLegacyDefaults() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let request = IPhoneExportRequest(
            jobID: UUID(),
            createdAt: date,
            dateRangeStart: date,
            dateRangeEnd: date,
            requestedBy: .cli,
            settingsPolicy: .requestedDatesOnly,
            responseMode: .rawJSON,
            rawProfile: .canonicalSourceRecordsV1
        )
        let decodedRequest = try JSONDecoder().decode(
            IPhoneExportRequest.self,
            from: JSONEncoder().encode(request)
        )
        XCTAssertEqual(decodedRequest.rawProfile, .canonicalSourceRecordsV1)

        let strictEnvelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [.failed(date: "2027-01-15", code: "healthkit_error")]
        )
        XCTAssertEqual(
            try JSONDecoder().decode(
                CanonicalRawResultEnvelope.self,
                from: JSONEncoder().encode(strictEnvelope)
            ),
            strictEnvelope
        )

        let current = SyncPeerCapabilities.current(platform: .iOS)
        XCTAssertTrue(current.supports(rawProfile: .canonicalSourceRecordsV1))
        XCTAssertTrue(current.supports(rawProfile: .healthDataProjection))
        XCTAssertTrue(current.supportsCanonicalHealthDataSelection)
        XCTAssertTrue(current.supportsRequestScopedContextAcquisition)
        XCTAssertEqual(current.canonicalArchiveSchemaVersions, [HealthKitRecordArchive.currentRecordSchemaVersion])
        XCTAssertEqual(current.canonicalRawResultSchemaVersions, [CanonicalRawResultEnvelope.currentSchemaVersion])

        let legacyRequestJSON = try JSONSerialization.data(withJSONObject: [
            "jobID": UUID().uuidString,
            "createdAt": date.timeIntervalSinceReferenceDate,
            "dateRangeStart": date.timeIntervalSinceReferenceDate,
            "dateRangeEnd": date.timeIntervalSinceReferenceDate,
            "requestedBy": "cli",
            "settingsPolicy": "requestedDatesOnly",
            "responseMode": "rawJSON"
        ])
        let legacyRequest = try JSONDecoder().decode(IPhoneExportRequest.self, from: legacyRequestJSON)
        XCTAssertNil(legacyRequest.rawProfile)

        let legacyCapabilitiesJSON = """
        {
          "protocolVersion": 2,
          "platform": "iOS",
          "supportsMacExportJobs": true,
          "supportsMacDestinationStatus": true,
          "supportsJobCancellation": true,
          "supportsGranularPayloads": true,
          "supportsIPhoneExportRequests": true
        }
        """.data(using: .utf8)!
        let legacyCapabilities = try JSONDecoder().decode(
            SyncPeerCapabilities.self,
            from: legacyCapabilitiesJSON
        )
        XCTAssertEqual(legacyCapabilities.canonicalArchiveSchemaVersions, [])
        XCTAssertEqual(legacyCapabilities.canonicalRawResultSchemaVersions, [])
        XCTAssertFalse(legacyCapabilities.supports(rawProfile: .canonicalSourceRecordsV1))
        XCTAssertFalse(legacyCapabilities.supports(rawProfile: .healthDataProjection))
        XCTAssertFalse(legacyCapabilities.supportsCanonicalHealthDataSelection)
        XCTAssertFalse(legacyCapabilities.supportsRequestScopedContextAcquisition)
    }

    #if os(macOS)
    func testControlBoundaryValidatesRFC6901PointerEscapes() {
        XCTAssertTrue(HealthMdControlServer.isValidCanonicalJSONPointer("/sleep/stages/0"))
        XCTAssertTrue(HealthMdControlServer.isValidCanonicalJSONPointer("/metadata/a~1b/~0value"))
        XCTAssertFalse(HealthMdControlServer.isValidCanonicalJSONPointer("sleep"))
        XCTAssertFalse(HealthMdControlServer.isValidCanonicalJSONPointer("/sleep/~2invalid"))
        XCTAssertFalse(HealthMdControlServer.isValidCanonicalJSONPointer("/sleep/~"))
    }

    @MainActor
    func testStrictSettingsForceGranularWithoutPersistingSavedSetting() {
        let suite = "CLIRawControlSafetyTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let saved = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        saved.includeGranularData = false
        saved.generateWeeklyRollups = true

        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let request = IPhoneExportRequest(
            jobID: UUID(),
            createdAt: date,
            dateRangeStart: date,
            dateRangeEnd: date,
            requestedBy: .cli,
            settingsPolicy: .requestedDatesOnly,
            responseMode: .rawJSON,
            rawProfile: .canonicalSourceRecordsV1
        )
        let temporary = IPhoneExportRequestSettingsResolver.settings(for: request, savedSettings: saved)

        XCTAssertTrue(temporary.includeGranularData)
        XCTAssertFalse(temporary.generateWeeklyRollups)
        XCTAssertFalse(temporary.summaryOnlyModeEnabled)
        XCTAssertFalse(saved.includeGranularData)
        XCTAssertTrue(saved.generateWeeklyRollups)

        let reloaded = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        XCTAssertFalse(reloaded.includeGranularData)
        XCTAssertTrue(reloaded.generateWeeklyRollups)
    }
    @MainActor
    func testCanonicalSelectionNarrowsMetricsAndDetailWithoutPersisting() throws {
        let suite = "CLIRawControlSafetyTests.canonical.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let saved = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        saved.metricSelection.enabledMetrics = ["steps", "heart_rate_avg", "workouts"]
        saved.includeGranularData = true
        saved.generateWeeklyRollups = true
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let selection = CanonicalHealthDataSelection(
            metricIDs: ["sleep_total", "sleep_rem"],
            detailLevel: .summary,
            objectPaths: ["/sleep"],
            fieldPointers: ["/sleep/totalDuration"]
        )
        let request = IPhoneExportRequest(
            jobID: UUID(),
            createdAt: date,
            dateRangeStart: date,
            dateRangeEnd: date,
            requestedBy: .cli,
            settingsPolicy: .requestedDatesOnly,
            responseMode: .rawJSON,
            rawProfile: .healthDataProjection,
            canonicalSelection: selection
        )
        let decoded = try JSONDecoder().decode(
            IPhoneExportRequest.self,
            from: JSONEncoder().encode(request)
        )
        XCTAssertEqual(decoded.canonicalSelection, selection)

        let temporary = IPhoneExportRequestSettingsResolver.settings(
            for: request,
            savedSettings: saved
        )
        XCTAssertEqual(temporary.metricSelection.enabledMetrics, ["sleep_rem", "sleep_total"])
        XCTAssertEqual(temporary.metricSelection.enabledCategories, [HealthMetricCategory.sleep.rawValue])
        XCTAssertFalse(temporary.includeGranularData)
        XCTAssertFalse(temporary.generateWeeklyRollups)
        XCTAssertFalse(temporary.summaryOnlyModeEnabled)
        XCTAssertEqual(saved.metricSelection.enabledMetrics, ["steps", "heart_rate_avg", "workouts"])
        XCTAssertTrue(saved.includeGranularData)
        XCTAssertTrue(saved.generateWeeklyRollups)
    }

    @MainActor
    func testRequestScopedContextSettingsOverrideSavedIPhoneMetricsWithoutPersisting() {
        let suite = "CLIRawControlSafetyTests.context.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let saved = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        saved.metricSelection.enabledMetrics = ["heart_rate"]
        saved.metricSelection.enabledCategories = [HealthMetricCategory.heart.rawValue]
        saved.includeGranularData = false
        saved.generateMonthlyRollups = true

        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let request = IPhoneExportRequest(
            jobID: UUID(),
            createdAt: now,
            dateSelection: .allAvailable,
            dateRangeStart: now,
            dateRangeEnd: now,
            requestedBy: .cli,
            settingsPolicy: .requestedDatesOnly,
            responseMode: .contextStore,
            canonicalSelection: CanonicalHealthDataSelection(
                metricIDs: ["steps"],
                sourceIDs: ["apple_health"],
                detailLevel: .lossless
            )
        )

        let temporary = IPhoneExportRequestSettingsResolver.settings(for: request, savedSettings: saved)
        XCTAssertEqual(temporary.metricSelection.enabledMetrics, ["steps"])
        XCTAssertEqual(
            temporary.metricSelection.enabledCategories,
            [HealthMetricCategory.activity.rawValue]
        )
        XCTAssertTrue(temporary.includeGranularData)
        XCTAssertFalse(temporary.generateMonthlyRollups)
        XCTAssertEqual(saved.metricSelection.enabledMetrics, ["heart_rate"])
        XCTAssertEqual(saved.metricSelection.enabledCategories, [HealthMetricCategory.heart.rawValue])
        XCTAssertFalse(saved.includeGranularData)
        XCTAssertTrue(saved.generateMonthlyRollups)
    }
    #endif

    func testSummaryProjectionIsCanonicalWithoutLosslessArchive() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let ownerDate = HealthKitDailyOwnershipMetadata.ownerDate(
            for: date,
            calendarTimeZoneIdentifier: TimeZone.current.identifier
        )
        let record = HealthData(
            date: date,
            healthKitRecordCaptureStatus: .notRequested
        )
        let day = try CanonicalRawDayResult.captured(
            record,
            customization: FormatCustomization(),
            expectsLosslessArchive: false
        )
        XCTAssertEqual(day.status, .completeEmpty)
        let selection = CanonicalHealthDataSelection(
            metricIDs: ["sleep_total"],
            detailLevel: .summary,
            objectPaths: ["/sleep"]
        )
        let envelope = CanonicalRawResultEnvelope(
            profile: .healthDataProjection,
            canonicalSelection: selection,
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: [ownerDate],
            days: [day]
        )
        XCTAssertEqual(
            envelope.strictValidationIssues(
                expectedDates: [ownerDate],
                expectedProfile: .healthDataProjection,
                expectsLosslessArchive: false
            ),
            []
        )
        let object = try XCTUnwrap(day.controlAPIJSONObject()["health_data"] as? [String: Any])
        XCTAssertEqual(object["schema"] as? String, "healthmd.health_data")
        XCTAssertEqual(object["schema_version"] as? Int, HealthMdExportSchema.appleV8Version)
        XCTAssertEqual(object["raw_capture_status"] as? String, "not_requested")
        XCTAssertNil(object["healthkit_record_archive"])
    }

    func testStreamableCaptureSpoolPreservesCanonicalBytesAndMetadata() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let record = HealthData(
            date: date,
            healthKitRecordCaptureStatus: .notRequested
        )
        let customization = FormatCustomization()
        let legacy = try CanonicalRawDayResult.captured(
            record,
            customization: customization,
            expectsLosslessArchive: false
        )
        let captured = try CanonicalRawDayResult.capturedSpool(
            record,
            customization: customization,
            expectsLosslessArchive: false
        )
        defer { captured.remove() }
        let item = try ConnectedCorpusSpoolItem.encodeRawDay(
            sourceDate: date,
            captured: captured,
            protocolVersion: ConnectedCorpusTransferCapabilities.streamableItemProtocolVersion
        )
        defer { item.remove() }
        let decoded = try ConnectedCorpusApplicationItemCodec.decodeRawDay(from: item.file.url)
        defer { decoded.canonicalJSONFile?.remove() }
        XCTAssertTrue(decoded.hasCanonicalJSON)
        XCTAssertEqual(decoded.day.date, legacy.date)
        XCTAssertEqual(decoded.day.status, legacy.status)
        XCTAssertEqual(decoded.day.captureStatus, legacy.captureStatus)
        XCTAssertEqual(decoded.day.queryStatusCounts, legacy.queryStatusCounts)
        XCTAssertEqual(
            try decoded.canonicalJSONFile.map {
                try String(contentsOf: $0.url, encoding: .utf8)
            },
            legacy.canonicalDailyJSON
        )
    }

    func testStrictEnvelopeRetainsCompleteEmptyDayAsCanonicalSuccess() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let ownerDate = "2027-01-15"
        let archive = makeArchive(
            date: date,
            ownerDate: ownerDate,
            captureStatus: .complete,
            queryResults: [makeQuery(date: date, status: .success, count: 0)]
        )
        let record = HealthData(
            date: date,
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "UTC"),
            healthKitRecordArchive: archive,
            healthKitRecordCaptureStatus: .complete
        )
        let customization = LifecycleHarness.retain(FormatCustomization())
        let day = try CanonicalRawDayResult.captured(record, customization: customization)
        let envelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: [ownerDate],
            days: [day]
        )

        XCTAssertEqual(day.status, .completeEmpty)
        XCTAssertNotNil(day.canonicalDailyJSON)
        XCTAssertFalse(envelope.hasPartialResult)
        XCTAssertEqual(envelope.calculatedCaptureSummary.retainedDayCount, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.completeEmptyDayCount, 1)

        let api = try envelope.controlAPIJSONObject()
        let apiDay = (api["days"] as? [[String: Any]])?.first
        let healthData = apiDay?["health_data"] as? [String: Any]
        XCTAssertEqual(healthData?["schema"] as? String, HealthMdExportSchema.identifier)
        XCTAssertNotNil(healthData?["schema_version"])
        XCTAssertNotNil(healthData?["time_context"])
        XCTAssertNotNil(healthData?["healthkit_record_archive"])

        #if os(macOS)
        let response = MacIPhoneExportRequestCoordinator.ExportResponse(
            status: .success,
            jobID: UUID(),
            message: "Complete",
            successCount: 1,
            totalCount: 1,
            filesWritten: 0,
            externalRecordCount: 0,
            destinationDisplayName: nil,
            destinationPath: nil,
            failureReason: nil,
            rawData: nil,
            rawResult: envelope
        )
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let responseObject = try XCTUnwrap(
            try JSONSerialization.jsonObject(with: response.controlAPIData(using: encoder)) as? [String: Any]
        )
        XCTAssertNil(responseObject["raw_data"])
        let rawResult = try XCTUnwrap(responseObject["raw_result"] as? [String: Any])
        let responseDay = try XCTUnwrap((rawResult["days"] as? [[String: Any]])?.first)
        XCTAssertTrue(responseDay["health_data"] is [String: Any])
        XCTAssertNil(responseDay["canonical_daily_json"])
        #endif
    }

    #if os(macOS)
    func testFileControlResponseReportsDailyNoteOnlyCountsWithoutFiles() throws {
        let response = MacIPhoneExportRequestCoordinator.ExportResponse(
            status: .success,
            jobID: UUID(),
            message: "Updated 2 daily notes",
            successCount: 2,
            totalCount: 2,
            filesWritten: 0,
            externalRecordCount: 0,
            dailyNotesUpdated: 2,
            dailyNotesSkipped: nil,
            destinationDisplayName: "Vault",
            destinationPath: "/tmp/Vault",
            failureReason: nil,
            rawData: nil,
            rawResult: nil
        )
        let data = try JSONEncoder().encode(response)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])

        XCTAssertEqual(object["files_written"] as? Int, 0)
        XCTAssertEqual(object["daily_notes_updated"] as? Int, 2)
        XCTAssertNil(object["daily_notes_skipped"])
    }

    func testControlAPIInjectionPreservesLargeCanonicalIntegers() throws {
        let canonicalJSON = """
        {"schema":"healthmd.health_data","schema_version":1,"time_context":{"calendar_timezone":"UTC","timestamp_timezone":"UTC"},"healthkit_record_archive":{},"large_unsigned":18446744073709551615}
        """
        let day = CanonicalRawDayResult(
            date: "2027-01-15",
            status: .complete,
            captureStatus: .complete,
            sampleCount: 1,
            recordCount: 1,
            queryStatusCounts: .init(),
            integrityWarningCount: 0,
            integrityWarningCodes: [],
            partialFailureCount: 0,
            partialFailureTypes: [],
            failureCode: nil,
            canonicalDailyJSON: canonicalJSON
        )
        let envelope = CanonicalRawResultEnvelope(
            createdAt: Date(timeIntervalSince1970: 1_800_000_000),
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [day]
        )
        let response = MacIPhoneExportRequestCoordinator.ExportResponse(
            status: .success,
            jobID: UUID(),
            message: "Complete",
            successCount: 1,
            totalCount: 1,
            filesWritten: 0,
            externalRecordCount: 0,
            destinationDisplayName: nil,
            destinationPath: nil,
            failureReason: nil,
            rawData: nil,
            rawResult: envelope
        )
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try response.controlAPIData(using: encoder)
        XCTAssertTrue(String(decoding: data, as: UTF8.self).contains("18446744073709551615"))
    }
    #endif

    func testStrictEnvelopeAggregatesPartialQueriesWarningsFailuresAndMissingDays() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let ownerDate = "2027-01-15"
        let archive = makeArchive(
            date: date,
            ownerDate: ownerDate,
            captureStatus: .partial,
            queryResults: [
                makeQuery(date: date, status: .success, count: 0),
                makeQuery(date: date, status: .unsupported, count: 0)
            ],
            warnings: [HealthKitRecordIntegrityWarning(code: "relationship_missing", message: "A related record was unavailable.")]
        )
        let record = HealthData(
            date: date,
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "UTC"),
            partialFailures: [ExportPartialFailure(
                date: date,
                dataType: "workouts",
                dateRangeDescription: ownerDate,
                errorDescription: "Query did not complete."
            )],
            healthKitRecordArchive: archive,
            healthKitRecordCaptureStatus: .partial
        )
        let day = try CanonicalRawDayResult.captured(
            record,
            customization: LifecycleHarness.retain(FormatCustomization())
        )
        let envelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: [ownerDate, "2027-01-16"],
            days: [day]
        )

        XCTAssertEqual(envelope.days.count, 2)
        XCTAssertEqual(envelope.days[0].status, .partial)
        XCTAssertEqual(envelope.days[1].status, .missing)
        XCTAssertEqual(envelope.missingDates, ["2027-01-16"])
        XCTAssertTrue(envelope.hasPartialResult)
        XCTAssertEqual(envelope.calculatedCaptureSummary.partialDayCount, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.missingDayCount, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.queryStatusCounts.success, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.queryStatusCounts.unsupported, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.integrityWarningCount, 1)
        XCTAssertEqual(envelope.calculatedCaptureSummary.partialFailureCount, 1)
    }

    func testStrictValidationRejectsWrongAndDuplicateDateSets() throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let wrongDates = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15", "2027-01-17"],
            days: [
                .failed(date: "2027-01-15", code: "healthkit_error"),
                .failed(date: "2027-01-17", code: "healthkit_error")
            ]
        )
        XCTAssertTrue(wrongDates.strictValidationIssues(
            expectedDates: ["2027-01-15", "2027-01-16"]
        ).contains("raw_result_date_set_mismatch"))

        let valid = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15", "2027-01-16"],
            days: [
                .failed(date: "2027-01-15", code: "healthkit_error"),
                .failed(date: "2027-01-16", code: "healthkit_error")
            ]
        )
        var object = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(valid)) as? [String: Any]
        )
        let days = try XCTUnwrap(object["days"] as? [[String: Any]])
        object["days"] = [days[0], days[0]]
        let duplicated = try JSONDecoder().decode(
            CanonicalRawResultEnvelope.self,
            from: JSONSerialization.data(withJSONObject: object)
        )
        let duplicateIssues = duplicated.strictValidationIssues(
            expectedDates: ["2027-01-15", "2027-01-16"]
        )
        XCTAssertTrue(duplicateIssues.contains("raw_result_duplicate_dates"))
        XCTAssertTrue(duplicateIssues.contains("raw_result_date_set_mismatch"))
    }

    func testStrictValidationRejectsWrongDailyVersionAndMissingArchive() {
        func day(json: String) -> CanonicalRawDayResult {
            CanonicalRawDayResult(
                date: "2027-01-15",
                status: .complete,
                captureStatus: .complete,
                sampleCount: 0,
                recordCount: 0,
                queryStatusCounts: .init(),
                integrityWarningCount: 0,
                integrityWarningCodes: [],
                partialFailureCount: 0,
                partialFailureTypes: [],
                failureCode: nil,
                canonicalDailyJSON: json
            )
        }
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let wrongVersion = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [day(json: """
            {"schema":"healthmd.health_data","schema_version":5,"healthkit_record_archive":{"schema":"healthmd.healthkit_records","schema_version":1}}
            """)]
        )
        XCTAssertTrue(wrongVersion.strictValidationIssues(
            expectedDates: ["2027-01-15"]
        ).contains("daily_schema_version_mismatch:2027-01-15"))

        let missingArchive = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [day(json: """
            {"schema":"healthmd.health_data","schema_version":\(HealthMdExportSchema.version)}
            """)]
        )
        XCTAssertTrue(missingArchive.strictValidationIssues(
            expectedDates: ["2027-01-15"]
        ).contains("canonical_archive_missing:2027-01-15"))
    }

    #if os(macOS)
    /// These exercise the existing Mac-initiated backend. They do not stand
    /// in for the missing phone-initiated Shortcut/receipt path in issue #173.
    @MainActor
    func testContextAcquisitionRejectsPeerMissingCapabilityWithoutSendingRequest() async throws {
        let service = SyncService()
        service.connectionState = .connected
        var peer = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(SyncPeerCapabilities.current(platform: .iOS))
        ) as? [String: Any])
        peer.removeValue(forKey: "supportsRequestScopedContextAcquisition")
        service.remoteCapabilities = try JSONDecoder().decode(
            SyncPeerCapabilities.self, from: JSONSerialization.data(withJSONObject: peer)
        )
        var sent = false
        service.testMessageSendObserver = { _ in sent = true }
        let coordinator = MacIPhoneExportRequestCoordinator()

        let response = await coordinator.requestExport(
            makeContextRequest(), syncService: service, destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.status, .unavailable)
        XCTAssertEqual(response.failureReason, "unsupported_context_acquisition")
        XCTAssertNil(response.jobID)
        XCTAssertNil(coordinator.activeJobID)
        XCTAssertFalse(sent, "never downgrade context acquisition into a file/raw request")
    }

    @MainActor
    func testContextAcquisitionRejectsProjectionPointersBeforeJobCreation() async {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var sent = false
        service.testMessageSendObserver = { _ in sent = true }
        let coordinator = MacIPhoneExportRequestCoordinator()
        let request = makeContextRequest(selection: CanonicalHealthDataSelection(
            metricIDs: ["steps"], sourceIDs: ["apple_health"], detailLevel: .summary,
            objectPaths: ["/activity"], fieldPointers: ["/activity/steps"]
        ))

        let response = await coordinator.requestExport(
            request, syncService: service, destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.status, .unavailable)
        XCTAssertEqual(response.failureReason, "invalid_context_selection")
        XCTAssertNil(coordinator.activeJobID)
        XCTAssertFalse(sent)
    }

    @MainActor
    func testContextAcquisitionWithoutFolderRetainsExactPendingJobAcrossRestart() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("context-pending-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let service = SyncService()
        let peerInstallationID = UUID()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: peerInstallationID)
        var sentRequests: [IPhoneExportRequest] = []
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message { sentRequests.append(request) }
        }
        let destination = MacDestinationStatus(
            isConnected: true, isReadyForExports: false,
            destinationFolderSelected: false, folderAccessHealthy: false,
            destinationDisplayName: nil, destinationPathForDisplay: nil,
            lastError: nil, activeJobID: nil, capabilities: .current(platform: .macOS)
        )
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)
        let request = makeContextRequest()
        let response = await coordinator.requestExport(
            request, syncService: service, destinationStatus: destination
        )
        let jobID = try XCTUnwrap(response.jobID)

        XCTAssertEqual(response.status, .timedOut, "waiter timeout is not completed context")
        XCTAssertEqual(sentRequests.count, 1)
        XCTAssertEqual(sentRequests.first?.responseMode, .contextStore)
        XCTAssertEqual(sentRequests.first?.canonicalSelection, request.canonicalSelection)
        XCTAssertEqual(sentRequests.first?.requestedDateIdentifiers, ["2027-01-15"])
        coordinator.handlePeerDisconnectForResume()

        let restored = MacIPhoneExportRequestCoordinator(rootURL: root)
        let pending = restored.jobResponse(jobID: jobID)
        XCTAssertEqual(pending.jobID, jobID)
        XCTAssertEqual(pending.status, .preparing)
        XCTAssertEqual(pending.durable, true)
        XCTAssertEqual(pending.paused, true)
        XCTAssertNil(pending.destinationPath)
        XCTAssertNil(pending.rawData)
        XCTAssertNil(pending.rawResult)

        // Simulate a fresh hello from the same installation after reconnect.
        // The mock transport has no live socket and clears capabilities on
        // send failure; scope validation requires a newly negotiated peer.
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: peerInstallationID)
        let changedSelection = makeContextRequest(jobID: jobID, selection: CanonicalHealthDataSelection(
            metricIDs: ["sleep_total"], sourceIDs: ["apple_health"], detailLevel: .summary
        ))
        let mismatch = await restored.requestExport(
            changedSelection, syncService: service, destinationStatus: destination
        )
        XCTAssertEqual(mismatch.failureReason, "job_id_request_mismatch")
        XCTAssertEqual(mismatch.jobID, jobID)
        XCTAssertEqual(sentRequests.count, 1, "resume cannot silently widen or change scope")
        XCTAssertEqual(restored.jobResponse(jobID: jobID).status, .preparing)
    }

    @MainActor
    private func makeConnectedService(installationID: UUID = UUID()) -> (SyncService, () -> [IPhoneExportRequest]) {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: installationID)
        var sent: [IPhoneExportRequest] = []
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message { sent.append(request) }
        }
        return (service, { sent })
    }

    @MainActor
    func testUnknownMetricIdentifiersAreRejectedWithoutPersistingAJob() async {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("unknown-metric-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let (service, sent) = makeConnectedService()
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)

        let response = await coordinator.requestExport(
            makeContextRequest(selection: CanonicalHealthDataSelection(
                metricIDs: ["not_a_real_metric"], sourceIDs: ["apple_health"], detailLevel: .summary
            )),
            syncService: service, destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.failureReason, "unsupported_canonical_selection")
        XCTAssertNil(coordinator.activeJobID)
        XCTAssertTrue(sent().isEmpty)
        let restored = MacIPhoneExportRequestCoordinator(rootURL: root)
        XCTAssertNil(restored.activeJobID, "a rejected request must leave no replayable job")
    }

    @MainActor
    func testPersistedPausedJobWithUnsupportedIdentifierIsDiscardedOnReconnect() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("paused-invalid-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let installationID = UUID()
        let (service, sent) = makeConnectedService(installationID: installationID)
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)
        let response = await coordinator.requestExport(
            makeContextRequest(), syncService: service, destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        coordinator.handlePeerDisconnectForResume()
        // Simulate a job persisted by a build that accepted these identifiers.
        let recordURL = root.appendingPathComponent(jobID.uuidString, isDirectory: true)
            .appendingPathComponent("record.json")
        let json = try String(contentsOf: recordURL, encoding: .utf8)
            .replacingOccurrences(of: "\"steps\"", with: "\"heartbeat_series_zz\"")
        try json.write(to: recordURL, atomically: true, encoding: .utf8)

        let restored = MacIPhoneExportRequestCoordinator(rootURL: root)
        let (reconnected, resent) = makeConnectedService(installationID: installationID)
        restored.resumePausedJobsAfterHello(
            syncService: reconnected, destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(sent().count, 1)
        XCTAssertTrue(resent().isEmpty, "an invalid paused job must never be replayed")
        XCTAssertNil(restored.activeJobID)
        XCTAssertNotEqual(restored.jobResponse(jobID: jobID).status, .preparing)
    }

    @MainActor
    func testPausedJobIsReplayedAtMostTwiceWithoutAcknowledgement() async throws {
        let installationID = UUID()
        let (service, _) = makeConnectedService(installationID: installationID)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let response = await coordinator.requestExport(
            makeContextRequest(), syncService: service, destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        var replays = 0
        for _ in 0..<4 {
            coordinator.handlePeerDisconnectForResume()
            let (again, resent) = makeConnectedService(installationID: installationID)
            coordinator.resumePausedJobsAfterHello(
                syncService: again, destinationStatus: makeDestinationStatus()
            )
            replays += resent().count
        }
        XCTAssertEqual(replays, MacIPhoneExportRequestCoordinator.maxUnacknowledgedReplays)
        XCTAssertNil(coordinator.activeJobID, "the crash-looping job must be failed, not left active")
        XCTAssertNotEqual(coordinator.jobResponse(jobID: jobID).status, .preparing)
    }

    @MainActor
    func testResetClearsPendingExportStateWithoutTouchingSettings() async throws {
        let (service, _) = makeConnectedService()
        let coordinator = MacIPhoneExportRequestCoordinator()
        UserDefaults.standard.set(true, forKey: "reset-test-setting")
        defer { UserDefaults.standard.removeObject(forKey: "reset-test-setting") }
        let response = await coordinator.requestExport(
            makeContextRequest(), syncService: service, destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        XCTAssertNotNil(coordinator.activeJobID)

        XCTAssertEqual(coordinator.resetLingeringJobs(), 1)

        XCTAssertNil(coordinator.activeJobID)
        XCTAssertEqual(coordinator.jobResponse(jobID: jobID).failureReason, "job_not_found")
        XCTAssertTrue(UserDefaults.standard.bool(forKey: "reset-test-setting"))
    }

    @MainActor
    private func makeContextRequest(
        jobID: UUID? = nil,
        selection: CanonicalHealthDataSelection? = nil
    ) -> MacIPhoneExportRequestCoordinator.ExportRequest {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        return .init(
            jobID: jobID, startDate: date, endDate: date,
            requestedDateIdentifiers: ["2027-01-15"], requestedBy: .cli,
            settingsPolicy: .requestedDatesOnly, responseMode: .contextStore, rawProfile: nil,
            canonicalSelection: selection ?? CanonicalHealthDataSelection(
                metricIDs: ["steps"], sourceIDs: ["apple_health"], detailLevel: .summary
            ),
            waitTimeoutSeconds: 0.02
        )
    }

    @MainActor
    func testCoordinatorAllowsMultiYearCorpusRequest() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var sentRequest: IPhoneExportRequest?
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message {
                sentRequest = request
            }
        }
        let coordinator = MacIPhoneExportRequestCoordinator()
        let calendar = Calendar.current
        let end = calendar.startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000))
        let start = try XCTUnwrap(calendar.date(byAdding: .day, value: -999, to: end))

        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: start,
                    endDate: end,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .writeFiles,
                    rawProfile: nil,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)

        XCTAssertEqual(sentRequest?.dateRangeStart, start)
        XCTAssertEqual(sentRequest?.dateRangeEnd, end)
        XCTAssertEqual(ExportOrchestrator.dateRange(from: start, to: end).count, 1_000)

        coordinator.complete(with: MacExportFailure(
            jobID: jobID,
            reason: .cancelled,
            message: "Test cleanup"
        ))
        let response = await task.value
        XCTAssertEqual(response.status, .cancelled)
    }

    @MainActor
    func testCoordinatorRejectsReusedJobIDWithDifferentImmutableRequest() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let jobID = UUID()
        let date = Calendar.current.startOfDay(for: Date(timeIntervalSince1970: 1_800_000_000))
        let firstTask = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    jobID: jobID,
                    startDate: date,
                    endDate: date,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .writeFiles,
                    rawProfile: nil,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let mismatch = await coordinator.requestExport(
            .init(
                jobID: jobID,
                startDate: date,
                endDate: date.addingTimeInterval(86_400),
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .writeFiles,
                rawProfile: nil,
                waitTimeoutSeconds: 30
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        XCTAssertEqual(mismatch.status, .unavailable)
        XCTAssertEqual(mismatch.failureReason, "job_id_request_mismatch")

        coordinator.complete(with: MacExportFailure(
            jobID: jobID,
            reason: .cancelled,
            message: "Test cleanup"
        ))
        _ = await firstTask.value
    }

    @MainActor
    func testCoordinatorPinsAllAvailableHistoryFromIPhoneAcknowledgement() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var sentRequest: IPhoneExportRequest?
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message {
                sentRequest = request
            }
        }
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("all-history-job-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)
        let placeholder = Date(timeIntervalSince1970: 1_800_000_000)
        let resolvedStart = Date(timeIntervalSince1970: 1_700_006_400)
        let resolvedEnd = Date(timeIntervalSince1970: 1_700_092_800)
        let identifiers = ["2023-11-15", "2023-11-16"]

        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    dateSelection: .allAvailable,
                    startDate: placeholder,
                    endDate: placeholder,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        XCTAssertEqual(sentRequest?.dateSelection, .allAvailable)
        XCTAssertNil(sentRequest?.requestedDateIdentifiers)

        coordinator.handleAccepted(IPhoneExportAcknowledgement(
            jobID: jobID,
            acceptedAt: placeholder,
            message: "Pinned all history",
            resolvedDateRangeStart: resolvedStart,
            resolvedDateRangeEnd: resolvedEnd,
            resolvedDateIdentifiers: identifiers
        ))
        let persisted = try Data(contentsOf: root
            .appendingPathComponent(jobID.uuidString, isDirectory: true)
            .appendingPathComponent("record.json"))
        let persistedJSON = try XCTUnwrap(
            JSONSerialization.jsonObject(with: persisted) as? [String: Any]
        )
        XCTAssertEqual(persistedJSON["resolvedDateIdentifiers"] as? [String], identifiers)

        let envelope = CanonicalRawResultEnvelope(
            createdAt: placeholder,
            sourceDeviceName: "iPhone",
            requestedDates: identifiers,
            days: identifiers.map { .failed(date: $0, code: "healthkit_error") }
        )
        XCTAssertTrue(coordinator.complete(with: envelope, jobID: jobID))
        let response = await task.value

        XCTAssertEqual(response.status, .partialSuccess)
        XCTAssertEqual(response.totalCount, 2)
    }

    @MainActor
    func testCoordinatorUsesLoopbackOwnedDurableJobControls() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)

        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .writeFiles,
                    rawProfile: nil,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)

        XCTAssertNotEqual(
            coordinator.jobResponse(jobID: jobID).failureReason,
            "job_not_found"
        )
        let cancelled = coordinator.cancelExport(
            jobID: jobID,
            syncService: service
        )
        XCTAssertEqual(cancelled.status, .cancelled)
        let taskResponse = await task.value
        XCTAssertEqual(taskResponse.status, .cancelled)
    }

    @MainActor
    func testCoordinatorRejectsAllAvailableHistoryOnLegacyPeer() async {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = SyncPeerCapabilities(
            protocolVersion: SyncPeerCapabilities.currentProtocolVersion,
            appVersion: "old",
            buildNumber: "1",
            platform: .iOS,
            supportsMacExportJobs: true,
            supportsMacDestinationStatus: true,
            supportsJobCancellation: true,
            supportsGranularPayloads: true,
            supportsIPhoneExportRequests: true
        )
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)

        let response = await coordinator.requestExport(
            .init(
                dateSelection: .allAvailable,
                startDate: date,
                endDate: date,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 30
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.status, .unavailable)
        XCTAssertEqual(response.failureReason, "unsupported_all_available_history")
    }

    @MainActor
    func testCoordinatorRejectsStrictRawProfileOnLegacyPeerWithoutDowngrade() async {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = SyncPeerCapabilities(
            protocolVersion: SyncPeerCapabilities.currentProtocolVersion,
            appVersion: "old",
            buildNumber: "1",
            platform: .iOS,
            supportsMacExportJobs: true,
            supportsMacDestinationStatus: true,
            supportsJobCancellation: true,
            supportsGranularPayloads: true,
            supportsIPhoneExportRequests: true
        )
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let response = await coordinator.requestExport(
            .init(
                startDate: date,
                endDate: date,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 30
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.status, .unavailable)
        XCTAssertEqual(response.failureReason, "unsupported_raw_profile")
        XCTAssertNil(response.rawData)
        XCTAssertNil(response.rawResult)
    }

    @MainActor
    func testCoordinatorMapsStrictIncompleteCaptureToPartialSuccess() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedDateIdentifiers: ["2027-01-15"],
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        let envelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [.failed(date: "2027-01-15", code: "healthkit_error")]
        )
        XCTAssertTrue(coordinator.complete(with: envelope, jobID: jobID))
        let response = await task.value

        XCTAssertEqual(response.status, .partialSuccess)
        XCTAssertEqual(response.failureReason, "incomplete_raw_capture")
        XCTAssertEqual(response.successCount, 0)
        XCTAssertNotNil(response.rawResult)
        XCTAssertNil(response.rawData)
    }

    @MainActor
    func testCoordinatorReturnsDiskBackedStrictCorpusControlResponse() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("strict-control-coordinator-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedDateIdentifiers: ["2027-01-15"],
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        let dayURL = try ConnectedTransferFile.makeRestrictedTemporaryFile(prefix: "strict-spool-day-test")
        try JSONEncoder().encode(
            CanonicalRawDayResult.failed(date: "2027-01-15", code: "healthkit_error")
        ).write(to: dayURL)
        defer { try? FileManager.default.removeItem(at: dayURL) }
        let strictSpool = try await CanonicalRawResultSpoolWriter.write(
            createdAt: date,
            sourceDeviceName: "iPhone",
            expectedDates: ["2027-01-15"],
            dayFiles: [dayURL]
        )

        coordinator.failNextPersistForTesting = true
        let uncertain = await coordinator.complete(with: strictSpool, jobID: jobID)
        XCTAssertEqual(uncertain, .retryable)
        let retrySpool = try await CanonicalRawResultSpoolWriter.write(
            createdAt: date,
            sourceDeviceName: "iPhone",
            expectedDates: ["2027-01-15"],
            dayFiles: [dayURL]
        )
        let completed = await coordinator.complete(with: retrySpool, jobID: jobID)
        XCTAssertEqual(completed, .installed)
        let response = await task.value
        let controlSpool = try XCTUnwrap(response.spooledControlResponse)
        let restored = MacIPhoneExportRequestCoordinator(rootURL: root)
        XCTAssertEqual(restored.jobResponse(jobID: jobID).status, .partialSuccess)
        try FileManager.default.removeItem(at: controlSpool.url)
        try FileManager.default.createDirectory(at: controlSpool.url, withIntermediateDirectories: false)
        try Data("corrupt".utf8).write(
            to: controlSpool.url.appendingPathComponent("nested-payload")
        )
        let replaySpool = try await CanonicalRawResultSpoolWriter.write(
            createdAt: date,
            sourceDeviceName: "iPhone",
            expectedDates: ["2027-01-15"],
            dayFiles: [dayURL]
        )
        let replayCompleted = await restored.complete(with: replaySpool, jobID: jobID)
        XCTAssertEqual(replayCompleted, .installed)
        XCTAssertFalse(FileManager.default.fileExists(atPath: replaySpool.file.url.path))
        let repairedResponse = restored.jobResponse(jobID: jobID)
        let repairedControlSpool = try XCTUnwrap(repairedResponse.spooledControlResponse)
        defer { repairedControlSpool.remove() }
        XCTAssertEqual(response.status, .partialSuccess)
        XCTAssertNil(response.rawResult)
        XCTAssertEqual(
            try ConnectedTransferFile.inspect(repairedControlSpool.url).sha256,
            repairedControlSpool.sha256
        )
        let object = try XCTUnwrap(
            JSONSerialization.jsonObject(
                with: Data(contentsOf: repairedControlSpool.url)
            ) as? [String: Any]
        )
        XCTAssertEqual(object["status"] as? String, "partial_success")
        let rawResult = try XCTUnwrap(object["raw_result"] as? [String: Any])
        XCTAssertEqual(rawResult["schema"] as? String, CanonicalRawResultEnvelope.schemaIdentifier)
    }

    @MainActor
    func testCoordinatorRejectsWrongSameCountStrictDateSet() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let start = Calendar.current.date(from: DateComponents(
            year: 2027,
            month: 1,
            day: 15,
            hour: 12
        ))!
        let end = Calendar.current.date(byAdding: .day, value: 1, to: start)!
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: start,
                    endDate: end,
                    requestedDateIdentifiers: ["2027-01-15", "2027-01-16"],
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        let envelope = CanonicalRawResultEnvelope(
            createdAt: start,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15", "2027-01-17"],
            days: [
                .failed(date: "2027-01-15", code: "healthkit_error"),
                .failed(date: "2027-01-17", code: "healthkit_error")
            ]
        )

        XCTAssertFalse(coordinator.complete(with: envelope, jobID: jobID))
        let response = await task.value
        XCTAssertEqual(response.status, .failure)
        XCTAssertEqual(response.failureReason, "raw_profile_response_mismatch")
        XCTAssertNil(response.rawResult)
    }

    @MainActor
    func testCoordinatorRejectsWholePayloadFallbackForStrictRaw() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        let envelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [.failed(date: "2027-01-15", code: "healthkit_error")]
        )
        XCTAssertTrue(coordinator.complete(with: IPhoneExportRawDataPayload(
            jobID: jobID,
            createdAt: date,
            sourceDeviceName: "iPhone",
            dateRangeStart: date,
            dateRangeEnd: date,
            totalDays: 1,
            records: [],
            failedDateDetails: [],
            settingsSnapshot: makeSettingsSnapshot(),
            strictResult: envelope
        )))
        let response = await task.value
        XCTAssertEqual(response.status, .failure)
        XCTAssertEqual(response.failureReason, "strict_raw_stream_required")
        XCTAssertNil(response.rawResult)
    }

    @MainActor
    func testCoordinatorDisconnectPausesAndDetachesWithoutCancellation() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var sentMessages: [SyncMessage] = []
        service.testMessageSendObserver = { sentMessages.append($0) }

        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        coordinator.cancelActiveRequestForDisconnect()
        let response = await task.value

        XCTAssertEqual(response.status, .accepted)
        XCTAssertEqual(response.paused, true)
        XCTAssertFalse(sentMessages.contains { message in
            if case .iphoneExportCancel(jobID: let cancelledID) = message { return cancelledID == jobID }
            return false
        })
        XCTAssertFalse(sentMessages.contains { message in
            if case .connectedTransferAbort(let abort) = message { return abort.jobID == jobID }
            return false
        })
        XCTAssertEqual(coordinator.jobResponse(jobID: jobID).paused, true)
    }

    @MainActor
    func testCoordinatorTimeoutDetachesWithoutCancellingAndAcceptsLateResult() async throws {
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var sentMessages: [SyncMessage] = []
        service.testMessageSendObserver = { sentMessages.append($0) }

        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let response = await coordinator.requestExport(
            .init(
                startDate: date,
                endDate: date,
                requestedDateIdentifiers: ["2027-01-15"],
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )

        XCTAssertEqual(response.status, .timedOut)
        let jobID = try XCTUnwrap(response.jobID)
        XCTAssertFalse(sentMessages.contains { message in
            if case .iphoneExportCancel(jobID: let cancelledID) = message { return cancelledID == jobID }
            return false
        })

        let envelope = CanonicalRawResultEnvelope(
            createdAt: date,
            sourceDeviceName: "iPhone",
            requestedDates: ["2027-01-15"],
            days: [.failed(date: "2027-01-15", code: "late")]
        )
        XCTAssertTrue(coordinator.complete(with: envelope, jobID: jobID))
        XCTAssertEqual(coordinator.jobResponse(jobID: jobID).status, .partialSuccess)
    }

    @MainActor
    func testCoordinatorPersistsDurableCorpusStatusFrontier() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("durable-corpus-status-\(UUID().uuidString)", isDirectory: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let service = SyncService()
        let peerInstallationID = UUID()
        service.connectionState = .connected
        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: peerInstallationID
        )
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
        let response = await coordinator.requestExport(
            .init(
                startDate: date,
                endDate: date,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        service.connectionState = .connected
        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: peerInstallationID
        )
        let sessionID = UUID()
        let fingerprint = ConnectedCorpusRequestFingerprint(
            sha256: String(repeating: "a", count: 64)
        )
        coordinator.handleCorpusStatus(
            ConnectedCorpusProgressSnapshot(
                jobID: jobID,
                sessionID: sessionID,
                requestFingerprint: fingerprint,
                state: .paused,
                processedDays: 183,
                totalDays: 365,
                committedPartitionCount: 41,
                committedBytes: 2_147_483_648,
                currentDate: date,
                message: "Waiting for iPhone",
                updatedAt: date,
                expiresAt: date.addingTimeInterval(7 * 24 * 60 * 60)
            ),
            syncService: service
        )
        coordinator.handleCorpusStatus(
            ConnectedCorpusProgressSnapshot(
                jobID: jobID,
                sessionID: sessionID,
                requestFingerprint: fingerprint,
                state: .preparing,
                processedDays: 12,
                totalDays: 365,
                committedPartitionCount: 3,
                committedBytes: 64,
                currentDate: date.addingTimeInterval(-86_400),
                message: "Delayed pre-ack status",
                updatedAt: date.addingTimeInterval(-60),
                expiresAt: date.addingTimeInterval(7 * 24 * 60 * 60)
            ),
            syncService: service
        )
        XCTAssertEqual(coordinator.jobResponse(jobID: jobID).durableState, "paused")

        coordinator.handlePreparationProgress(IPhoneExportPreparationProgress(
            jobID: jobID,
            processedDays: 2,
            totalDays: 365,
            currentDate: date.addingTimeInterval(-86_400),
            message: "Delayed preparation progress"
        ))
        XCTAssertEqual(coordinator.jobResponse(jobID: jobID).durableState, "paused")
        coordinator.handlePeerDisconnectForResume()

        let restored = MacIPhoneExportRequestCoordinator(
            rootURL: root,
            now: { date.addingTimeInterval(60) }
        )
        let status = restored.jobResponse(jobID: jobID)
        XCTAssertEqual(status.paused, true)
        XCTAssertEqual(status.durable, true)
        XCTAssertEqual(status.durableState, "paused")
        XCTAssertEqual(status.sessionID, sessionID)
        XCTAssertEqual(status.processedDays, 183)
        XCTAssertEqual(status.committedPartitions, 41)
        XCTAssertEqual(status.committedBytes, 2_147_483_648)
    }

    @MainActor
    func testCoordinatorRejectsInboundProgressAndCompletionAfterFixedExpiry() async throws {
        var clock = Date(timeIntervalSince1970: 1_800_000_000)
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: UUID())
        let coordinator = MacIPhoneExportRequestCoordinator(now: { clock })
        let response = await coordinator.requestExport(
            .init(
                startDate: clock,
                endDate: clock,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        clock = clock.addingTimeInterval(8 * 24 * 60 * 60)

        coordinator.handlePreparationProgress(IPhoneExportPreparationProgress(
            jobID: jobID,
            processedDays: 1,
            totalDays: 1,
            currentDate: clock,
            message: "Late progress"
        ))
        XCTAssertFalse(coordinator.complete(with: MacExportFailure(
            jobID: jobID,
            reason: .exportWriteFailure,
            message: "Late completion",
            underlyingError: nil,
            occurredAt: clock
        )))
        let status = coordinator.jobResponse(jobID: jobID)
        XCTAssertEqual(status.status, .unavailable)
        XCTAssertEqual(status.failureReason, "job_not_found")
    }

    @MainActor
    func testCoordinatorTerminalCorpusStatusPersistsFinalFrontierAndWireState() async throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let service = SyncService()
        let peerInstallationID = UUID()
        service.connectionState = .connected
        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: peerInstallationID
        )
        let coordinator = MacIPhoneExportRequestCoordinator(now: { date })
        var locallyTerminatedJobID: UUID?
        var terminalStatusRequestedPeerNotification: Bool?
        coordinator.onRequestTermination = { jobID, notifyPeer in
            locallyTerminatedJobID = jobID
            terminalStatusRequestedPeerNotification = notifyPeer
        }
        let response = await coordinator.requestExport(
            .init(
                startDate: date,
                endDate: date,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)
        service.connectionState = .connected
        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: peerInstallationID
        )
        let sessionID = UUID()
        coordinator.handleCorpusStatus(
            ConnectedCorpusProgressSnapshot(
                jobID: jobID,
                sessionID: sessionID,
                requestFingerprint: ConnectedCorpusRequestFingerprint(
                    sha256: String(repeating: "b", count: 64)
                ),
                state: .expired,
                processedDays: 90,
                totalDays: 100,
                committedPartitionCount: 22,
                committedBytes: 987_654_321,
                message: "Durable iPhone checkpoint expired.",
                updatedAt: date,
                expiresAt: date
            ),
            syncService: service
        )

        let status = coordinator.jobResponse(jobID: jobID)
        XCTAssertEqual(status.status, .failure)
        XCTAssertEqual(status.durableState, "expired")
        XCTAssertEqual(status.sessionID, sessionID)
        XCTAssertEqual(status.processedDays, 90)
        XCTAssertEqual(status.committedPartitions, 22)
        XCTAssertEqual(status.committedBytes, 987_654_321)
        XCTAssertEqual(locallyTerminatedJobID, jobID)
        XCTAssertEqual(terminalStatusRequestedPeerNotification, false)
    }

    @MainActor
    func testCoordinatorCancelDoesNotTargetDifferentIPhoneInstallation() async throws {
        let service = SyncService()
        let originalPeerID = UUID()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: originalPeerID)
        let coordinator = MacIPhoneExportRequestCoordinator()
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let response = await coordinator.requestExport(
            .init(
                startDate: date,
                endDate: date,
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .rawJSON,
                rawProfile: .canonicalSourceRecordsV1,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        let jobID = try XCTUnwrap(response.jobID)

        var sentRemoteCancellation = false
        var cancelledLocalSession = false
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: UUID())
        service.testMessageSendObserver = { message in
            switch message {
            case .iphoneExportCancel, .connectedTransferAbort:
                sentRemoteCancellation = true
            default:
                break
            }
        }
        coordinator.onRequestTermination = { cancelledJobID, notifyPeer in
            cancelledLocalSession = cancelledJobID == jobID
            XCTAssertFalse(notifyPeer)
        }

        let cancellation = coordinator.cancelExport(jobID: jobID, syncService: service)
        XCTAssertEqual(cancellation.status, .cancelled)
        XCTAssertTrue(cancelledLocalSession)
        XCTAssertFalse(sentRemoteCancellation)

        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: originalPeerID
        )
        coordinator.resumePausedJobsAfterHello(
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        XCTAssertTrue(sentRemoteCancellation, "The cancellation tombstone must reach the bound iPhone after reconnect")
    }

    @MainActor
    func testCoordinatorRestoresEveryPreviouslyShippedDurableJournalVersion() async throws {
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        for legacyVersion in [2, 3] {
            let root = FileManager.default.temporaryDirectory
                .appendingPathComponent("durable-v\(legacyVersion)-restore-\(UUID().uuidString)", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: root) }
            let service = SyncService()
            service.connectionState = .connected
            service.remoteCapabilities = .current(platform: .iOS)
            let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
            let response = await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 0.02
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
            let jobID = try XCTUnwrap(response.jobID)
            let recordURL = root
                .appendingPathComponent(jobID.uuidString, isDirectory: true)
                .appendingPathComponent("record.json")
            var object = try XCTUnwrap(
                JSONSerialization.jsonObject(with: Data(contentsOf: recordURL)) as? [String: Any]
            )
            object["version"] = legacyVersion
            try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
                .write(to: recordURL, options: .atomic)

            let restored = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
            XCTAssertNotEqual(
                restored.jobResponse(jobID: jobID).failureReason,
                "job_not_found",
                "Durable v\(legacyVersion) journals must not be deleted during migration"
            )
        }
    }

    @MainActor
    func testCoordinatorMigratesLegacyUnboundJobOnlyForAuthenticatedLivePeer() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("durable-v1-binding-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let jobID = UUID()
        let sourceInstallationID = UUID()
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(
            platform: .iOS,
            installationID: sourceInstallationID
        )
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
        _ = await coordinator.requestExport(
            .init(
                jobID: jobID,
                startDate: date,
                endDate: date,
                requestedDateIdentifiers: ["2027-01-15"],
                requestedBy: .cli,
                settingsPolicy: .requestedDatesOnly,
                responseMode: .writeFiles,
                rawProfile: nil,
                waitTimeoutSeconds: 0.02
            ),
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )

        let recordURL = root
            .appendingPathComponent(jobID.uuidString, isDirectory: true)
            .appendingPathComponent("record.json")
        var persisted = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: recordURL)) as? [String: Any]
        )
        persisted["version"] = 1
        persisted.removeValue(forKey: "sourceInstallationID")
        persisted.removeValue(forKey: "destinationInstallationID")
        try JSONSerialization.data(withJSONObject: persisted, options: [.sortedKeys])
            .write(to: recordURL, options: .atomic)

        let settings = makeSettingsSnapshot()
        let manifest = ConnectedCorpusExportManifest(
            mode: .writeFiles,
            createdAt: date,
            sourceDeviceName: "Legacy iPhone",
            dateRangeStart: date,
            dateRangeEnd: date,
            requestedDates: [date],
            requestedDateIdentifiers: ["2027-01-15"],
            transferDates: [date],
            settingsSnapshot: settings,
            requestedTarget: nil
        )
        let sessionID = UUID()
        let fingerprint = try ConnectedCorpusRequestFingerprint.make(for: manifest)
        let binding = ConnectedCorpusPeerBinding(
            sourceInstallationID: sourceInstallationID,
            destinationInstallationID: service.installationID
        )
        let session = ConnectedCorpusTransferSession(
            sessionID: sessionID,
            jobID: jobID,
            requestFingerprint: fingerprint,
            protocolVersion: 2,
            createdAt: date,
            peerBinding: binding
        )
        let open = ConnectedCorpusTransferOpen(
            session: session,
            partition: ConnectedCorpusPartitionDescriptor(
                sessionID: sessionID,
                jobID: jobID,
                index: 0,
                sourceDates: [date],
                byteCount: 1,
                sha256: String(repeating: "a", count: 64),
                previousSHA256: nil
            ),
            exportManifest: manifest
        )

        let restored = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
        XCTAssertTrue(restored.accepts(
            open,
            localInstallationID: service.installationID,
            remoteInstallationID: sourceInstallationID
        ))

        let migrated = MacIPhoneExportRequestCoordinator(rootURL: root, now: { date })
        XCTAssertFalse(migrated.accepts(
            open,
            localInstallationID: service.installationID,
            remoteInstallationID: UUID()
        ))
        XCTAssertTrue(migrated.accepts(
            open,
            localInstallationID: service.installationID,
            remoteInstallationID: sourceInstallationID
        ))
    }

    @MainActor
    func testCoordinatorRestoresExactPausedRequestAndFixedExpiry() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("durable-job-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        var original: IPhoneExportRequest?
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message { original = request }
        }
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root)
        let date = Date(timeIntervalSince1970: 1_800_000_000)
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: date,
                    endDate: date,
                    requestedDateIdentifiers: ["2027-01-15"],
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 30
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        coordinator.handlePeerDisconnectForResume()
        _ = await task.value

        let restored = MacIPhoneExportRequestCoordinator(rootURL: root)
        let restoredStatus = restored.jobResponse(jobID: jobID)
        XCTAssertEqual(restoredStatus.status, .preparing)
        XCTAssertEqual(restoredStatus.paused, true)
        let expiresAt = try XCTUnwrap(restoredStatus.expiresAt)
        XCTAssertEqual(
            expiresAt.timeIntervalSince(try XCTUnwrap(original?.createdAt)),
            MacIPhoneExportRequestCoordinator.jobLifetime,
            accuracy: 0.001
        )

        var resent: IPhoneExportRequest?
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS, installationID: UUID())
        service.testMessageSendObserver = { message in
            if case .iphoneExportRequest(let request) = message { resent = request }
        }
        restored.resumePausedJobsAfterHello(
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        XCTAssertNil(resent, "A different iPhone installation must not receive the durable request")

        service.remoteCapabilities = .current(platform: .iOS)
        restored.resumePausedJobsAfterHello(
            syncService: service,
            destinationStatus: makeDestinationStatus()
        )
        XCTAssertEqual(resent, original)
        XCTAssertEqual(restored.cancelExport(jobID: jobID, syncService: service).status, .cancelled)
    }

    @MainActor
    func testCoordinatorRetentionTracksLaterCorpusSessionRecoveryWindow() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("corpus-retention-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let base = Date(timeIntervalSince1970: 1_800_000_000)
        var clock = base
        let service = SyncService()
        service.connectionState = .connected
        service.remoteCapabilities = .current(platform: .iOS)
        let coordinator = MacIPhoneExportRequestCoordinator(rootURL: root, now: { clock })
        let task = Task { @MainActor in
            await coordinator.requestExport(
                .init(
                    startDate: base,
                    endDate: base,
                    requestedDateIdentifiers: ["2027-01-15"],
                    requestedBy: .cli,
                    settingsPolicy: .requestedDatesOnly,
                    responseMode: .rawJSON,
                    rawProfile: .canonicalSourceRecordsV1,
                    waitTimeoutSeconds: 0.02
                ),
                syncService: service,
                destinationStatus: makeDestinationStatus()
            )
        }
        while coordinator.activeJobID == nil { await Task.yield() }
        let jobID = try XCTUnwrap(coordinator.activeJobID)
        _ = await task.value

        clock = base.addingTimeInterval(60 * 60)
        let settings = makeSettingsSnapshot()
        let manifest = ConnectedCorpusExportManifest(
            mode: .strictRaw,
            createdAt: clock,
            sourceDeviceName: "iPhone",
            dateRangeStart: base,
            dateRangeEnd: base,
            requestedDates: [base],
            requestedDateIdentifiers: ["2027-01-15"],
            transferDates: [base],
            settingsSnapshot: settings,
            rawProfile: .canonicalSourceRecordsV1,
            requestedTarget: nil
        )
        let sessionID = UUID()
        let fingerprint = try ConnectedCorpusRequestFingerprint.make(for: manifest)
        let session = ConnectedCorpusTransferSession(
            sessionID: sessionID,
            jobID: jobID,
            requestFingerprint: fingerprint,
            protocolVersion: ConnectedCorpusTransferCapabilities.rangePlanProtocolVersion,
            createdAt: clock
        )
        let descriptor = ConnectedCorpusPartitionDescriptor(
            sessionID: sessionID,
            jobID: jobID,
            index: 0,
            sourceDates: [base],
            byteCount: 1,
            sha256: String(repeating: "a", count: 64),
            previousSHA256: nil
        )
        coordinator.handleCorpusSession(
            ConnectedCorpusTransferOpen(
                session: session,
                partition: descriptor,
                exportManifest: manifest
            ),
            disposition: ConnectedCorpusTransferDisposition(
                sessionID: sessionID,
                jobID: jobID,
                partitionIndex: 0,
                partitionSHA256: descriptor.sha256,
                disposition: .accept,
                nextPartitionIndex: 0,
                message: "accepted"
            )
        )
        XCTAssertEqual(
            coordinator.jobResponse(jobID: jobID).expiresAt,
            clock.addingTimeInterval(MacIPhoneExportRequestCoordinator.jobLifetime)
        )

        clock = base.addingTimeInterval(
            MacIPhoneExportRequestCoordinator.jobLifetime + 30 * 60
        )
        let withinSessionWindow = MacIPhoneExportRequestCoordinator(rootURL: root, now: { clock })
        XCTAssertNotEqual(withinSessionWindow.jobResponse(jobID: jobID).status, .unavailable)

        clock = base.addingTimeInterval(
            MacIPhoneExportRequestCoordinator.jobLifetime + 60 * 60 + 1
        )
        let expired = MacIPhoneExportRequestCoordinator(rootURL: root, now: { clock })
        XCTAssertEqual(expired.jobResponse(jobID: jobID).status, .unavailable)
    }

    func testControlServerLoopbackFramingValidationAndTimeoutBounds() throws {
        XCTAssertTrue(HealthMdControlServer.isLoopbackEndpoint(.hostPort(
            host: NWEndpoint.Host("127.0.0.1"), port: 17645
        )))
        XCTAssertTrue(HealthMdControlServer.isLoopbackEndpoint(.hostPort(
            host: NWEndpoint.Host("::1"), port: 17645
        )))
        XCTAssertFalse(HealthMdControlServer.isLoopbackEndpoint(.hostPort(
            host: NWEndpoint.Host("192.168.1.10"), port: 17645
        )))

        let oversizedHeader = Data(repeating: 65, count: HealthMdControlServer.maximumHeaderBytes + 1)
        XCTAssertEqual(
            HealthMdControlServer.framingDecision(for: oversizedHeader),
            .reject(statusCode: 431, error: "request_headers_too_large")
        )
        let oversizedBodyRequest = Data("POST /v1/exports HTTP/1.1\r\nContent-Length: \(HealthMdControlServer.maximumBodyBytes + 1)\r\n\r\n".utf8)
        XCTAssertEqual(
            HealthMdControlServer.framingDecision(for: oversizedBodyRequest),
            .reject(statusCode: 413, error: "request_body_too_large")
        )
        XCTAssertEqual(
            HealthMdControlServer.framingDecision(for: Data("GET /v1/status HTTP/1.1\r\n".utf8)),
            .incomplete
        )
        XCTAssertEqual(HealthMdControlServer.receiveDeadlineSeconds, 10)

        XCTAssertFalse(HealthMdControlServer.isValidWaitTimeout(.nan))
        XCTAssertFalse(HealthMdControlServer.isValidWaitTimeout(.infinity))
        XCTAssertFalse(HealthMdControlServer.isValidWaitTimeout(4.999))
        XCTAssertTrue(HealthMdControlServer.isValidWaitTimeout(5))
        XCTAssertTrue(HealthMdControlServer.isValidWaitTimeout(900))
        XCTAssertFalse(HealthMdControlServer.isValidWaitTimeout(900.001))

        let wrongMethod = HealthMdControlServer.ParsedHTTPRequest(
            method: "DELETE",
            path: "/v1/exports",
            headers: ["host": "127.0.0.1:17645"],
            body: Data()
        )
        XCTAssertEqual(
            HealthMdControlServer.validationDecision(for: wrongMethod),
            .reject(statusCode: 405, error: "method_not_allowed")
        )
        let wrongContentType = HealthMdControlServer.ParsedHTTPRequest(
            method: "POST",
            path: "/v1/exports",
            headers: ["host": "127.0.0.1:17645", "content-length": "2", "content-type": "text/plain"],
            body: Data("{}".utf8)
        )
        XCTAssertEqual(
            HealthMdControlServer.validationDecision(for: wrongContentType),
            .reject(statusCode: 415, error: "application_json_required")
        )
        let validPost = HealthMdControlServer.ParsedHTTPRequest(
            method: "POST",
            path: "/v1/exports",
            headers: ["host": "127.0.0.1:17645", "content-length": "2", "content-type": "application/json; charset=utf-8"],
            body: Data("{}".utf8)
        )
        XCTAssertEqual(HealthMdControlServer.validationDecision(for: validPost), .valid)

        let agentPost = HealthMdControlServer.ParsedHTTPRequest(
            method: "POST",
            path: "/v1/agent/query",
            headers: ["host": "127.0.0.1:17645", "content-length": "2", "content-type": "application/json"],
            body: Data("{}".utf8)
        )
        XCTAssertEqual(HealthMdControlServer.validationDecision(for: agentPost), .valid)
        let agentGetWithBody = HealthMdControlServer.ParsedHTTPRequest(
            method: "GET",
            path: "/v1/agent/readiness",
            headers: ["host": "127.0.0.1:17645"],
            body: Data("{}".utf8)
        )
        XCTAssertEqual(
            HealthMdControlServer.validationDecision(for: agentGetWithBody),
            .reject(statusCode: 400, error: "unexpected_body")
        )

        func req(_ method: String, _ headers: [String: String]) -> HealthMdControlServer.ParsedHTTPRequest {
            var h = headers
            if method == "POST" { h["content-length"] = "2"; h["content-type"] = "application/json" }
            return .init(method: method, path: method == "POST" ? "/v1/agent/query" : "/v1/status",
                         headers: h, body: method == "POST" ? Data("{}".utf8) : Data())
        }
        for method in ["GET", "POST"] {
            for host in ["127.0.0.1:17645", "localhost:17645", "[::1]:17645"] {
                XCTAssertEqual(HealthMdControlServer.validationDecision(for: req(method, ["host": host])), .valid)
            }
            let forbidden = HealthMdControlServer.RequestValidationDecision.reject(statusCode: 403, error: "host_not_allowed")
            XCTAssertEqual(HealthMdControlServer.validationDecision(for: req(method, ["host": "attacker.example:17645"])), forbidden)
            XCTAssertEqual(HealthMdControlServer.validationDecision(for: req(method, [:])), forbidden)
            XCTAssertEqual(HealthMdControlServer.validationDecision(for: req(method, ["host": "127.0.0.1:80"])), forbidden)
            XCTAssertEqual(
                HealthMdControlServer.validationDecision(for: req(method, ["host": "127.0.0.1:17645", "origin": "http://attacker.example:17645"])),
                .reject(statusCode: 403, error: "origin_not_allowed")
            )
            XCTAssertEqual(
                HealthMdControlServer.validationDecision(for: req(method, ["host": "127.0.0.1:17645", "sec-fetch-site": "same-origin"])),
                .reject(statusCode: 403, error: "origin_not_allowed")
            )
            XCTAssertEqual(
                HealthMdControlServer.validationDecision(for: req(method, ["host": "127.0.0.1:17645", "sec-fetch-site": "none"])),
                .valid
            )
        }

        let generatedJobID = UUID()
        let enrichedPost = try HealthMdControlServer.requestByInjectingExportJobID(
            generatedJobID,
            into: validPost
        )
        XCTAssertEqual(HealthMdControlServer.exportJobID(from: enrichedPost.body), generatedJobID)

        let statusPath = "/v1/exports/\(generatedJobID.uuidString.lowercased())"
        XCTAssertEqual(HealthMdControlServer.exportJobRoute(statusPath)?.jobID, generatedJobID)
        XCTAssertNil(HealthMdControlServer.exportJobRoute(statusPath)?.action)
        let resumeRequest = HealthMdControlServer.ParsedHTTPRequest(
            method: "POST",
            path: statusPath + "/resume",
            headers: ["host": "127.0.0.1:17645", "content-length": "2", "content-type": "application/json"],
            body: Data("{}".utf8)
        )
        XCTAssertEqual(HealthMdControlServer.validationDecision(for: resumeRequest), .valid)
        XCTAssertEqual(HealthMdControlServer.exportJobRoute(resumeRequest.path)?.action, "resume")
    }
    #endif

    private func makeArchive(
        date: Date,
        ownerDate: String,
        captureStatus: HealthKitRecordCaptureStatus,
        queryResults: [HealthKitQueryResult],
        warnings: [HealthKitRecordIntegrityWarning] = []
    ) -> HealthKitRecordArchive {
        HealthKitRecordArchive(
            captureStatus: captureStatus,
            dailyOwnership: HealthKitDailyOwnershipMetadata(
                ownerDate: ownerDate,
                intervalStart: date,
                intervalEnd: date.addingTimeInterval(86_400),
                calendarTimeZoneIdentifier: "UTC"
            ),
            queryManifest: HealthKitQueryManifest(results: queryResults),
            integrityWarnings: warnings
        )
    }

    private func makeQuery(
        date: Date,
        status: HealthKitQueryResultStatus,
        count: Int
    ) -> HealthKitQueryResult {
        HealthKitQueryResult(
            identifier: "HKQuantityTypeIdentifierStepCount.\(status.rawValue)",
            objectTypeIdentifier: "HKQuantityTypeIdentifierStepCount",
            operation: "sampleQuery",
            metricIDs: ["steps"],
            interval: HealthKitQueryInterval(startDate: date, endDate: date.addingTimeInterval(86_400)),
            status: status,
            recordCount: count
        )
    }

    #if os(macOS)
    @MainActor
    private func makeDestinationStatus() -> MacDestinationStatus {
        MacDestinationStatus(
            isConnected: true,
            isReadyForExports: true,
            destinationFolderSelected: true,
            folderAccessHealthy: true,
            destinationDisplayName: "Exports",
            destinationPathForDisplay: nil,
            lastError: nil,
            activeJobID: nil,
            capabilities: .current(platform: .macOS)
        )
    }

    @MainActor
    private func makeSettingsSnapshot() -> ExportSettingsSnapshot {
        let suite = "CLIRawControlSafetyTests.snapshot.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        let settings = LifecycleHarness.retain(AdvancedExportSettings(userDefaults: defaults))
        settings.includeGranularData = true
        return .from(settings)
    }
    #endif
}
