#if os(iOS)
import HealthKit
import XCTest
@testable import HealthMd

/// Lab results to a clinic (daily-connection.md, "Lab results"). Fictional records and clinic only.
/// iPhone only: other builds have no Health Records access.
@MainActor
final class ClinicLabResultsTests: XCTestCase {
    // STATIC RETENTION JUSTIFICATION: Match the observation teardown policy in
    // docs/testing/lifecycle-audit.md; these isolated fixtures have no live effects.
    private static var retained: [AnyObject] = []
    private static let labs = LabResults.metricID

    private let destination = APIExportDestinationSnapshot(
        endpointURL: URL(string: "https://intake.clinic.example/healthmd")!, authorizationHeaderValue: nil,
        displayName: "Clinic", redactedEndpointDescription: "intake.clinic.example")

    private var store: FakeHealthStore!
    private var manager: HealthKitManager!
    private var settings: AdvancedExportSettings!
    private var uploads: [String] = []
    private var messages: [(body: [String: Any], type: String, endpoint: URL)] = []
    private var messageError: Error?

    override func setUp() async throws {
        let defaults = UserDefaults(suiteName: "ClinicLabResultsTests.\(UUID().uuidString)")!
        store = FakeHealthStore()
        store.querySumResult = { _, _ in 1_234 }
        manager = HealthKitManager(store: store, userDefaults: defaults)
        settings = AdvancedExportSettings(userDefaults: defaults)
        settings.metricSelection.deselectAll()
        settings.metricSelection.enabledMetrics = ["steps", Self.labs]
        Self.retained += [store, manager, settings]
        uploads = []
        messages = []
        messageError = nil
    }

    private var dates: [Date] {
        let today = Calendar.current.startOfDay(for: Date())
        return [Calendar.current.date(byAdding: .day, value: -1, to: today)!, today]
    }

    private func choice(_ types: Set<String>) -> ClinicDataChoice {
        ClinicDataChoice(types: types, sendAt: "07:00", request: nil)
    }

    private func addLabRecord(identifier: String = HealthKitRecordCatalog.clinicalLabResultIdentifier) {
        let json = Data("""
            {"resourceType":"Observation","id":"a1","status":"final","issued":"\(LabResults.day(Date(), timeZone: .current))",
             "code":{"text":"LDL Cholesterol"},"subject":{"display":"Alex Example"},
             "performer":[{"display":"Dr. Sam Sample"}],"valueQuantity":{"value":131,"unit":"mg/dL"}}
            """.utf8)
        let record = ClinicalDocumentVisionHealthKitRecordMapper.clinical(
            HealthKitClinicalRecordValue(
                envelope: HealthKitSpecializedSampleEnvelope(
                    originalUUID: UUID(), objectTypeIdentifier: identifier, recordKind: .clinical,
                    startDate: Date(), endDate: Date(),
                    sourceRevision: HealthKitSourceRevision(
                        name: "Example Hospital", bundleIdentifier: "com.example"),
                    metadata: [:]),
                clinicalTypeIdentifier: identifier, displayName: "LDL for Alex Example",
                fhirResource: HealthKitFHIRResourceValue(
                    resourceType: "Observation", identifier: "a1", fhirVersionString: "4.0.1", fhirVersionMajor: 4,
                    fhirVersionMinor: 0, fhirVersionPatch: 1, fhirRelease: "R4",
                    sourceURLString: "https://fhir.example.test/r4", rawJSONData: json)),
            selectedMetricIDs: [Self.labs])
        store.specializedRecordResult = HealthKitSpecializedRecordQueryResult(records: [record])
    }

    private func failLabRead(code: Int64 = Int64(HKError.Code.unknownError.rawValue)) {
        store.specializedRecordResult = HealthKitSpecializedRecordQueryResult(recordQueryResults: [HealthKitQueryResult(
            identifier: HealthKitRecordCatalog.clinicalLabResultIdentifier,
            objectTypeIdentifier: HealthKitRecordCatalog.clinicalLabResultIdentifier,
            operation: "queryClinicalRecords", metricIDs: [Self.labs],
            interval: HealthKitQueryInterval(startDate: Date(), endDate: Date()), status: .failure, recordCount: 0,
            error: HealthKitQueryError(domain: HKError.errorDomain, code: code, description: "Synthetic"))])
    }

    private func send(_ scope: @escaping () -> APIEndpointExportRunner.ClinicSendScope) async
        -> ExportOrchestrator.ExportResult {
        await APIEndpointExportRunner.export(dates: dates, healthKitManager: manager, settings: settings,
            destination: destination, clinicSendScope: { _ in scope() },
            upload: { batch, _ in
                self.uploads.append(String(decoding: batch.body, as: UTF8.self))
                return APIExportUploadResult(statusCode: 202, responseBodyPreview: nil)
            },
            sendClinicMessage: { body, type, endpoint in
                if let error = self.messageError { throw error }
                self.messages.append((try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:], type, endpoint))
            })
    }

    func testOnlyLabsAmongClinicalRecordsAreOfferedAndTheyArePrivate() {
        XCTAssertEqual(ClinicDataCatalog.metrics.filter { $0.category == .clinicalRecords }.map(\.id), [Self.labs])
        XCTAssertTrue(ClinicDataCatalog.isPrivate(Self.labs))
        XCTAssertEqual(ClinicDataCatalog.name(Self.labs), "Lab results")
        XCTAssertEqual(ClinicDataCatalog.groupSummary([Self.labs]), "Lab results")
    }

    func testRestrictKeepsLabRecordsOutOfTheDailyUpload() throws {
        let snapshot = ExportSettingsSnapshot.from(settings)
        let restricted = try XCTUnwrap(choice(["steps", Self.labs]).restrict(snapshot))
        XCTAssertEqual(restricted.metricSelection.enabledMetricIDs, ["steps"])
        XCTAssertTrue(restricted.metricSelection.nativeDetailMetricIDs.isEmpty)
        XCTAssertNil(choice([Self.labs]).restrict(snapshot))
        XCTAssertTrue(choice([Self.labs]).narrowed(snapshot).metricSelection.enabledMetricIDs.isEmpty)
    }

    func testDailyDataAndLabResultsAreSentApart() async throws {
        addLabRecord()
        let result = await send { .clinic(self.choice(["steps", Self.labs])) }
        XCTAssertTrue(result.isFullSuccess, "\(result.failedDateDetails) \(result.partialFailures)")
        XCTAssertFalse(uploads.isEmpty)
        for private_ in ["LDL", "Alex Example", "Sam Sample", "fhir", "clinical"] {
            XCTAssertFalse(uploads.joined().localizedCaseInsensitiveContains(private_), private_)
        }
        XCTAssertEqual(messages.count, 1, "one message for the whole send")
        let message = try XCTUnwrap(messages.first)
        XCTAssertEqual(message.type, "clinic-lab-results.v1")
        XCTAssertEqual(message.endpoint, destination.endpointURL)
        let results = try XCTUnwrap(message.body["results"] as? [[String: Any]])
        XCTAssertEqual(results.first?["name"] as? String, "LDL Cholesterol")
        XCTAssertEqual(results.first?["value"] as? Double, 131)
        XCTAssertFalse("\(message.body)".contains("Example"), "names nobody")

        let query = try XCTUnwrap(store.specializedRecordQueries.first)
        XCTAssertEqual(store.specializedRecordQueries.count, 1)
        XCTAssertEqual(query.entries.map(\.objectTypeIdentifier), [HealthKitRecordCatalog.clinicalLabResultIdentifier])
        let days = Calendar.current.dateComponents([.day], from: query.interval.startDate,
                                                   to: Calendar.current.startOfDay(for: Date())).day
        XCTAssertEqual(days, LabResults.windowDays - 1)
    }

    func testLabsAreNotReadUnlessChosen() async {
        addLabRecord()
        for scope: APIEndpointExportRunner.ClinicSendScope in [.clinic(choice(["steps"])), .refused] {
            _ = await send { scope }
        }
        XCTAssertTrue(messages.isEmpty)
        XCTAssertTrue(store.specializedRecordQueries.isEmpty)
    }

    func testAChoiceOfLabsOnlySendsJustTheMessage() async {
        addLabRecord()
        let result = await send { .clinic(self.choice([Self.labs])) }
        XCTAssertTrue(result.isFullSuccess)
        XCTAssertTrue(uploads.isEmpty)
        XCTAssertEqual(messages.count, 1)

        // Nothing to send is not a failure to retry.
        store.specializedRecordResult = HealthKitSpecializedRecordQueryResult()
        let empty = await send { .clinic(self.choice([Self.labs])) }
        XCTAssertEqual(messages.count, 1)
        XCTAssertEqual(empty.successCount, 0)
        XCTAssertTrue(empty.didCompleteAllRequestedDates)
        XCTAssertTrue(empty.failedDateDetails.allSatisfy { $0.reason == .noHealthData })

        failLabRead(code: Int64(HKError.Code.errorDatabaseInaccessible.rawValue))
        let locked = await send { .clinic(self.choice([Self.labs])) }
        XCTAssertEqual(locked.primaryFailureReason, .deviceLocked)
        XCTAssertFalse(locked.didCompleteAllRequestedDates)
    }

    func testALabFailureKeepsTheDailyUploadAndIsNotFullSuccess() async {
        addLabRecord()
        messageError = APIExportClientError.serverRejected(statusCode: 500, body: nil)
        let rejected = await send { .clinic(self.choice(["steps", Self.labs])) }
        failLabRead()
        messageError = nil
        let unreadable = await send { .clinic(self.choice(["steps", Self.labs])) }
        for result in [rejected, unreadable] {
            XCTAssertEqual(result.successCount, 2)
            XCTAssertEqual(result.remainingDates(from: dates), [], "no day is sent again")
            XCTAssertTrue(result.missedLabResults)
            XCTAssertTrue(result.isPartialSuccess)
            XCTAssertFalse(result.isFullSuccess)
        }
        XCTAssertTrue(messages.isEmpty)
        XCTAssertFalse(uploads.isEmpty)
    }

    func testTurningLabsOffDuringASendStopsTheMessage() async {
        addLabRecord()
        var checks = 0
        let result = await send {
            checks += 1
            return .clinic(self.choice(checks == 1 ? ["steps", Self.labs] : ["steps"]))
        }
        XCTAssertTrue(result.isFullSuccess)
        XCTAssertTrue(messages.isEmpty)
    }

    /// Two requests in a row lose the second sheet on a real iPhone, and joining a clinic never finishes.
    func testLabResultsShareOneRequestWithTheOtherTypes() async throws {
        XCTAssertTrue(manager.canRequestLabResults)
        _ = try await manager.requestAuthorization(forMetricIDs: ["steps", Self.labs])
        let asked = Set(store.requestedReadTypes.map(\.identifier))
        XCTAssertEqual(asked, [HealthKitRecordCatalog.clinicalLabResultIdentifier, HKQuantityTypeIdentifier.stepCount.rawValue])
    }

    func testThePromptAsksForLabResultsOnly() async {
        await manager.requestLabResultsAuthorization()
        XCTAssertEqual(store.requestedReadTypes.map(\.identifier), [HealthKitRecordCatalog.clinicalLabResultIdentifier])
        let unsupported = FakeHealthStore()
        unsupported.supportsHealthRecords = false
        let other = HealthKitManager(store: unsupported, userDefaults: UserDefaults(suiteName: UUID().uuidString)!)
        Self.retained += [unsupported, other]
        await other.requestLabResultsAuthorization()
        XCTAssertTrue(unsupported.requestedReadTypes.isEmpty, "never falls back to asking for everything")
    }
}
#endif
