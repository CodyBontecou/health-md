//
//  ExportSchemaSignatureTests.swift
//  HealthMdTests
//
//  Guards the public export schema contract. If any exporter shape, metric key,
//  unit, or data-dictionary metadata changes, this test fails until the schema
//  version is intentionally bumped after a production release and the
//  versioned signature fixture is regenerated.
//

import XCTest
import CryptoKit
@testable import HealthMd

private enum ExportSchemaSignatureFixtures {
    static let metricCustomization: FormatCustomization = {
        let c = FormatCustomization()
        c.unitPreference = .metric
        return c
    }()

    static let imperialCustomization: FormatCustomization = {
        let c = FormatCustomization()
        c.unitPreference = .imperial
        return c
    }()

    static var extendedCSVDay: HealthData {
        // Keep the committed v7 signature independent of the test runner's
        // local timezone. The original fixture was generated in Puerto Rico,
        // so pin that context instead of rewriting a shipped schema fixture.
        var data = HealthData(
            date: ExportFixtures.referenceDate,
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "America/Puerto_Rico")
        )
        data.cyclingPerformance = CyclingPerformanceData(
            cyclingSpeed: 8.2,
            cyclingPower: 215,
            cyclingCadence: 88,
            cyclingFTP: 260
        )
        data.vitamins = VitaminsData(vitaminA: 800, vitaminC: 95)
        data.minerals = MineralsData(calcium: 1_000, chromium: 35)
        data.reproductiveHealth = ReproductiveHealthData(menstrualFlow: "medium")
        data.other = OtherHealthData(uvExposure: 4, timeInDaylight: 92)
        return data
    }

    /// A day whose sleep session carries overnight readings in every series (apple-v14).
    static var sleepSessionDay: HealthData {
        let start = ExportFixtures.referenceDate
        var data = HealthData(
            date: start,
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "America/Puerto_Rico")
        )
        let at = start.addingTimeInterval(3_600)
        data.sleep = SleepData(
            totalDuration: 3_600, sessionStart: start, sessionEnd: start.addingTimeInterval(7_200),
            sessionSamples: SleepSessionSamples(
                heartRateSamples: [TimeSample(timestamp: at, value: 52)],
                hrvSamples: [TimeSample(timestamp: at, value: 44)],
                respiratoryRateSamples: [TimeSample(timestamp: at, value: 14)],
                bloodOxygenSamples: [TimeSample(timestamp: at, value: 0.96)]))
        return data
    }

    /// One workout with every optional scalar, including the apple-v13 effort fields.
    static var workoutDay: HealthData {
        let start = ExportFixtures.referenceDate
        var data = HealthData(
            date: start,
            timeContext: ExportTimeContext(calendarTimeZoneIdentifier: "America/Puerto_Rico")
        )
        data.workouts = [WorkoutData(
            workoutType: .running,
            healthKitActivityType: "running",
            healthKitActivityTypeRawValue: 37,
            startTime: start,
            isIndoor: false,
            duration: 1_800,
            calories: 250,
            distance: 5_000,
            avgHeartRate: 154,
            maxHeartRate: 175,
            minHeartRate: 95,
            avgRunningCadence: 168,
            avgStrideLength: 1.1,
            avgGroundContactTime: 240,
            avgVerticalOscillation: 8.5,
            avgCyclingCadence: 88,
            avgPower: 238,
            maxPower: 410,
            effortScore: 8,
            estimatedEffortScore: 6.5,
            elevationGainMeters: 152,
            elevationLossMeters: 48
        )]
        return data
    }
}

final class ExportSchemaSignatureTests: XCTestCase {
    func testSchemaMetadataConstantsRemainStableForCurrentProductionRollout() {
        XCTAssertEqual(HealthMdExportSchema.identifier, "healthmd.health_data")
        XCTAssertEqual(HealthMdExportSchema.version, 14)
        XCTAssertEqual(HealthMdExportSchema.appleV8Version, 8)
        XCTAssertEqual(HealthMdExportSchema.dataDictionaryFilename, "_healthmd_data_dictionary.json")
        XCTAssertEqual(HealthRollupExportSchema.identifier, "healthmd.rollup_summary")
        XCTAssertNotEqual(HealthRollupExportSchema.identifier, HealthMdExportSchema.identifier)
    }

    @MainActor
    func testExportSchemaSignatureMatchesVersionedFixture() throws {
        let current = try ExportSchemaSignatureSnapshot.current()
        let fixtureURL = Self.fixtureURL(for: current.schemaVersion)
        let existing = try Self.readSnapshotIfPresent(at: fixtureURL)
        let environment = ProcessInfo.processInfo.environment
        let shouldUpdate = environment["UPDATE_EXPORT_SCHEMA_SIGNATURE"] == "1"
            || FileManager.default.fileExists(atPath: Self.updateMarkerURL.path)
        let allowUnshippedVersionRewrite = environment["ALLOW_UNSHIPPED_SCHEMA_SIGNATURE_REWRITE"] == "1"

        if shouldUpdate {
            if let existing,
               existing.schemaVersion == current.schemaVersion,
               existing.fingerprint != current.fingerprint,
               !allowUnshippedVersionRewrite {
                XCTFail("""
                Refusing to update export schema signature for an existing schema version.

                Current schema_version: \(current.schemaVersion)
                Existing fingerprint: \(existing.fingerprint)
                Current fingerprint:  \(current.fingerprint)

                If this schema version has already shipped, bump HealthMdExportSchema.version
                first, then rerun scripts/update-export-schema-signature.sh.

                If this schema version has not shipped yet, rerun with
                ALLOW_UNSHIPPED_SCHEMA_SIGNATURE_REWRITE=1 and review the fixture diff.
                """)
                return
            }

            try Self.encoder.encode(current).write(to: Self.updateOutputURL, options: .atomic)
            return
        }

        guard let existing else {
            XCTFail("""
            Missing export schema signature fixture:
            \(fixtureURL.path)

            Run scripts/update-export-schema-signature.sh after confirming
            HealthMdExportSchema.version is correct for the current schema.
            """)
            return
        }

        XCTAssertEqual(existing.schema, current.schema)
        XCTAssertEqual(existing.schemaVersion, current.schemaVersion, """
        Export schema signature fixture is for schema_version \(existing.schemaVersion),
        but code declares schema_version \(current.schemaVersion).
        Run scripts/update-export-schema-signature.sh after intentional version changes.
        """)

        XCTAssertEqual(existing.fingerprint, current.fingerprint, """
        Export schema changed but its versioned signature fixture was not updated.

        Schema: \(current.schema)
        schema_version: \(current.schemaVersion)
        Expected fingerprint: \(existing.fingerprint)
        Current fingerprint:  \(current.fingerprint)

        Policy:
        - Bump HealthMdExportSchema.version for intentional schema changes after a production release.
        - Keep the same version only for schemas that have not shipped yet, and review the fixture diff.
        - Then run scripts/update-export-schema-signature.sh.
        - Do not update the fixture to hide accidental export-schema drift.
        """)

        XCTAssertEqual(existing.payload, current.payload)
    }

    /// Daily notes, raw CLI results and the Rust renderer still use shipped apple-v8, so its frozen
    /// fixture must keep matching the projection byte for byte.
    @MainActor
    func testAppleV8ProjectionStillMatchesItsShippedFixture() throws {
        let fixture = try XCTUnwrap(Self.readSnapshotIfPresent(at: Self.fixtureURL(for: 8)))
        XCTAssertEqual(try ExportSchemaSignaturePayload.appleV8Projection(), fixture.payload)
    }

    @MainActor
    func testSleepSessionSamplesExistOnlyInTheCurrentDailySchema() throws {
        let config = ExportSchemaSignatureFixtures.metricCustomization
        let day = ExportSchemaSignatureFixtures.sleepSessionDay
        let payload = try ExportSchemaSignaturePayload.current()
        XCTAssertTrue(payload.jsonSleepSessionShapePaths?.contains("$.sleep.sessionSamples.heartRateSamples[].value:number") == true)
        XCTAssertTrue(payload.jsonSleepSessionShapePaths?.contains("$.sleep.sessionSamples.hrvSamples[].timestamp:string") == true)
        XCTAssertTrue(try day.toJSONThrowing(customization: config).contains("\"schema_version\" : 14"))

        var v12 = day
        v12.compatibilityDetailProfile = .appleV12
        var morningEnds = HealthData(
            date: day.date,
            timeContext: ExportTimeContext(
                calendarTimeZoneIdentifier: "America/Puerto_Rico", sleepDayAttribution: .morningEnds))
        morningEnds.sleep = day.sleep
        XCTAssertFalse(morningEnds.toCSV(customization: config).contains("Sleep Session"))
        XCTAssertFalse(morningEnds.toMarkdown(customization: config).contains("Overnight"))
        for older in [day.appleV8Projection(), v12] {
            XCTAssertFalse(try older.toJSONThrowing(customization: config).contains("sessionSamples"))
            XCTAssertFalse(older.toCSV(customization: config).contains("Sleep Session"))
            XCTAssertFalse(older.toMarkdown(customization: config).contains("Overnight"))
        }
    }

    @MainActor
    func testWorkoutEffortFieldsExistOnlyInTheCurrentDailySchema() throws {
        let config = ExportSchemaSignatureFixtures.metricCustomization
        let day = ExportSchemaSignatureFixtures.workoutDay
        let payload = try ExportSchemaSignaturePayload.current()
        XCTAssertTrue(payload.jsonWorkoutShapePaths?.contains("$.workouts[].effortScore:number") == true)
        XCTAssertTrue(payload.jsonWorkoutShapePaths?.contains("$.workouts[].estimatedEffortScore:number") == true)
        XCTAssertEqual(payload.csvWorkoutRowContracts?.filter { $0.metric.contains("Effort") }.count, 2)
        XCTAssertTrue(day.toMarkdown(customization: config).contains("Effort Score"))

        var v12 = day
        v12.compatibilityDetailProfile = .appleV12
        for older in [day.appleV8Projection(), v12] {
            XCTAssertFalse(try older.toJSONThrowing(customization: config).lowercased().contains("effort"))
            XCTAssertFalse(older.toCSV(customization: config).contains("Effort"))
            XCTAssertFalse(older.toMarkdown(customization: config).contains("Effort"))
        }
        let v8 = try day.appleV8Projection().toJSONThrowing(customization: config)
        XCTAssertTrue(v8.contains("\"schema_version\" : 8"))
        XCTAssertTrue(v8.contains("\"maxPower\""), "only the effort fields are removed")
    }

    /// apple-v12 is a separately versioned successor profile with its own fixture. Its
    /// fingerprint covers every `detailSamples` array and the v12 identity rows/keys; the v8
    /// fixture above is independent and must stay byte-identical.
    @MainActor
    func testAppleV12ExportSchemaSignatureMatchesVersionedFixture() throws {
        XCTAssertEqual(AppleDetailExpansionSchema.version, 12)
        XCTAssertEqual(AppleDetailExpansionSchema.profile, "apple-v12")
        let current = try AppleV12ExportSchemaSignatureSnapshot.current()
        let fixtureURL = Self.fixtureURL(for: current.schemaVersion)
        let existing: AppleV12ExportSchemaSignatureSnapshot? = FileManager.default.fileExists(atPath: fixtureURL.path)
            ? try Self.decoder.decode(AppleV12ExportSchemaSignatureSnapshot.self, from: Data(contentsOf: fixtureURL))
            : nil
        let environment = ProcessInfo.processInfo.environment
        let shouldUpdate = environment["UPDATE_EXPORT_SCHEMA_SIGNATURE"] == "1"
            || FileManager.default.fileExists(atPath: Self.updateMarkerURL.path)
        let allowUnshippedVersionRewrite = environment["ALLOW_UNSHIPPED_SCHEMA_SIGNATURE_REWRITE"] == "1"

        if shouldUpdate {
            if let existing, existing.fingerprint != current.fingerprint, !allowUnshippedVersionRewrite {
                XCTFail("""
                Refusing to update the apple-v12 export schema signature for an existing fixture.
                Existing fingerprint: \(existing.fingerprint)
                Current fingerprint:  \(current.fingerprint)
                Introduce a new successor profile, or rerun with ALLOW_UNSHIPPED_SCHEMA_SIGNATURE_REWRITE=1
                only while apple-v12 is unshipped, and review the fixture diff.
                """)
                return
            }
            try Self.encoder.encode(current).write(to: Self.appleV12UpdateOutputURL, options: .atomic)
            return
        }

        let fixture = try XCTUnwrap(existing, """
        Missing apple-v12 export schema signature fixture: \(fixtureURL.path)
        Run scripts/update-export-schema-signature.sh.
        """)
        XCTAssertEqual(fixture.schema, current.schema)
        XCTAssertEqual(fixture.schemaVersion, current.schemaVersion)
        XCTAssertEqual(fixture.schemaProfile, current.schemaProfile)
        XCTAssertEqual(fixture.fingerprint, current.fingerprint, """
        apple-v12 export schema changed but its signature fixture was not updated.
        Expected fingerprint: \(fixture.fingerprint)
        Current fingerprint:  \(current.fingerprint)
        Do not update the fixture to hide accidental drift.
        """)
        XCTAssertEqual(fixture.payload, current.payload)
    }

    private static var appleV12UpdateOutputURL: URL {
        URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("healthmd-export-schema-signature-apple-v12.json")
    }

    fileprivate static func fixtureURL(for schemaVersion: Int) -> URL {
        fixturesDirectory.appendingPathComponent("export_schema_signature_v\(schemaVersion).json")
    }

    fileprivate static var updateMarkerURL: URL {
        fixturesDirectory.appendingPathComponent(".update-export-schema-signature")
    }

    private static var updateOutputURL: URL {
        URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("healthmd-export-schema-signature-current.json")
    }

    private static var fixturesDirectory: URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // Export
            .deletingLastPathComponent() // HealthMdTests
            .appendingPathComponent("Fixtures/Export")
    }

    private static func readSnapshotIfPresent(at url: URL) throws -> ExportSchemaSignatureSnapshot? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try decoder.decode(ExportSchemaSignatureSnapshot.self, from: Data(contentsOf: url))
    }

    fileprivate static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return encoder
    }()

    fileprivate static let decoder = JSONDecoder()
}

private struct ExportSchemaSignatureSnapshot: Codable, Equatable {
    let schema: String
    let schemaVersion: Int
    let fingerprint: String
    let payload: ExportSchemaSignaturePayload

    @MainActor
    static func current() throws -> ExportSchemaSignatureSnapshot {
        let payload = try ExportSchemaSignaturePayload.current()
        let canonicalPayload = try ExportSchemaSignatureTestsEncoder.encode(payload)
        let fingerprint = SHA256.hash(data: canonicalPayload)
            .map { String(format: "%02x", $0) }
            .joined()

        return ExportSchemaSignatureSnapshot(
            schema: HealthMdExportSchema.identifier,
            schemaVersion: HealthMdExportSchema.version,
            fingerprint: fingerprint,
            payload: payload
        )
    }
}

private struct ExportSchemaSignaturePayload: Codable, Equatable {
    let schema: String
    let markdownFrontmatterTopLevelKeys: [String]
    let obsidianBasesFrontmatterTopLevelKeys: [String]
    let markdownProviderFrontmatterTopLevelKeys: [String]
    let obsidianBasesProviderFrontmatterTopLevelKeys: [String]
    let jsonShapePaths: [String]
    let jsonProviderShapePaths: [String]
    let jsonGranularShapePaths: [String]
    let jsonLosslessShapePaths: [String]
    let csvHeader: [String]
    let csvRowContracts: [CSVRowContract]
    let csvExtendedRowContracts: [CSVRowContract]
    let csvProviderRowContracts: [CSVRowContract]
    let csvGranularRowContracts: [CSVRowContract]
    let csvLosslessRowContracts: [CSVRowContract]
    let dataDictionaryMetric: [DataDictionaryEntrySignature]
    let dataDictionaryImperial: [DataDictionaryEntrySignature]
    /// Workout detail coverage starts at apple-v13; older fixtures omit these keys.
    var markdownWorkoutDetailLabels: [String]?
    var jsonWorkoutShapePaths: [String]?
    var csvWorkoutRowContracts: [CSVRowContract]?
    /// Overnight sleep-session samples start at apple-v14; older fixtures omit these keys.
    var markdownSleepSessionHeadings: [String]?
    var jsonSleepSessionShapePaths: [String]?
    var csvSleepSessionRowContracts: [CSVRowContract]?

    @MainActor
    static func current() throws -> ExportSchemaSignaturePayload {
        let metric = ExportSchemaSignatureFixtures.metricCustomization
        let day = ExportSchemaSignatureFixtures.workoutDay
        var payload = try make { $0 }
        payload.markdownWorkoutDetailLabels = day.toMarkdown(customization: metric)
            .components(separatedBy: "\n")
            .compactMap { line in
                guard line.hasPrefix("- **"), let end = line.range(of: ":**") else { return nil }
                return String(line[line.index(line.startIndex, offsetBy: 4)..<end.lowerBound])
            }
        payload.jsonWorkoutShapePaths = try jsonShapePaths(day.toJSON(customization: metric))
        payload.csvWorkoutRowContracts = csvRowContracts(day.toCSV(customization: metric))
        let sleepDay = ExportSchemaSignatureFixtures.sleepSessionDay
        payload.markdownSleepSessionHeadings = sleepDay.toMarkdown(customization: metric)
            .components(separatedBy: "\n").filter { $0.hasPrefix("<summary>Overnight") }
            .map { $0.replacingOccurrences(of: #"\(\d+ readings\)"#, with: "(n readings)", options: .regularExpression) }
        payload.jsonSleepSessionShapePaths = try jsonShapePaths(sleepDay.toJSON(customization: metric))
        payload.csvSleepSessionRowContracts = csvRowContracts(sleepDay.toCSV(customization: metric))
        return payload
    }

    @MainActor
    static func appleV8Projection() throws -> ExportSchemaSignaturePayload {
        try make { $0.appleV8Projection() }
    }

    @MainActor
    private static func make(
        _ project: (HealthData) -> HealthData
    ) throws -> ExportSchemaSignaturePayload {
        let metric = ExportSchemaSignatureFixtures.metricCustomization
        let imperial = ExportSchemaSignatureFixtures.imperialCustomization

        return ExportSchemaSignaturePayload(
            schema: HealthMdExportSchema.identifier,
            markdownFrontmatterTopLevelKeys: Self.frontmatterTopLevelKeys(
                project(ExportFixtures.fullDay).toMarkdown(customization: metric)
            ),
            obsidianBasesFrontmatterTopLevelKeys: Self.frontmatterTopLevelKeys(
                project(ExportFixtures.fullDay).toObsidianBases(customization: metric)
            ),
            markdownProviderFrontmatterTopLevelKeys: Self.frontmatterTopLevelKeys(
                project(ExportFixtures.whoopDay).toMarkdown(customization: metric)
            ),
            obsidianBasesProviderFrontmatterTopLevelKeys: Self.frontmatterTopLevelKeys(
                project(ExportFixtures.whoopDay).toObsidianBases(customization: metric)
            ),
            jsonShapePaths: try Self.jsonShapePaths(
                project(ExportFixtures.fullDay).toJSON(customization: metric)
            ),
            jsonProviderShapePaths: try Self.jsonShapePaths(
                project(ExportFixtures.whoopDay).toJSON(customization: metric)
            ),
            jsonGranularShapePaths: try Self.jsonShapePaths(
                project(ExportFixtures.fullDayGranular).toJSON(customization: metric)
            ),
            jsonLosslessShapePaths: try Self.jsonShapePaths(
                project(ExportFixtures.losslessDay).toJSON(customization: metric)
            ),
            csvHeader: Self.csvHeader(project(ExportFixtures.fullDay).toCSV(customization: metric)),
            csvRowContracts: Self.csvRowContracts(project(ExportFixtures.fullDay).toCSV(customization: metric)),
            csvExtendedRowContracts: Self.csvRowContracts(
                project(ExportSchemaSignatureFixtures.extendedCSVDay).toCSV(customization: metric)
            ),
            csvProviderRowContracts: Self.csvRowContracts(project(ExportFixtures.whoopDay).toCSV(customization: metric)),
            csvGranularRowContracts: Self.csvRowContracts(project(ExportFixtures.fullDayGranular).toCSV(customization: metric)),
            csvLosslessRowContracts: Self.csvRowContracts(project(ExportFixtures.losslessDay).toCSV(customization: metric)),
            dataDictionaryMetric: Self.dataDictionaryEntries(using: metric),
            dataDictionaryImperial: Self.dataDictionaryEntries(using: imperial)
        )
    }

    fileprivate static func frontmatterTopLevelKeys(_ output: String) -> [String] {
        let lines = output.components(separatedBy: "\n")
        guard lines.first == "---" else { return [] }

        var keys: [String] = []
        for line in lines.dropFirst() {
            if line == "---" { break }
            guard !line.hasPrefix(" "), let separator = line.firstIndex(of: ":") else { continue }
            keys.append(String(line[..<separator]))
        }
        return Array(Set(keys)).sorted()
    }

    fileprivate static func jsonShapePaths(_ jsonString: String) throws -> [String] {
        let data = Data(jsonString.utf8)
        let object = try JSONSerialization.jsonObject(with: data)
        return Self.jsonShapePaths(for: object, path: "$", includeSelf: false).sorted()
    }

    private static func jsonShapePaths(for value: Any, path: String, includeSelf: Bool = true) -> [String] {
        var paths: [String] = []

        if value is NSNull {
            if includeSelf { paths.append("\(path):null") }
            return paths
        }

        if let dict = value as? [String: Any] {
            if includeSelf { paths.append("\(path):object") }
            for key in dict.keys.sorted() {
                if let child = dict[key] {
                    paths.append(contentsOf: jsonShapePaths(for: child, path: "\(path).\(key)"))
                }
            }
            return paths
        }

        if let array = value as? [Any] {
            if includeSelf { paths.append("\(path):array") }
            if array.isEmpty {
                paths.append("\(path)[]:empty")
            } else {
                // Arrays such as canonical records are heterogeneous by design.
                // Union every element's normalized shape so a later payload
                // variant cannot change unnoticed just because it was not first.
                for element in array {
                    paths.append(contentsOf: jsonShapePaths(for: element, path: "\(path)[]"))
                }
            }
            return Array(Set(paths))
        }

        if let number = value as? NSNumber {
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                paths.append("\(path):bool")
            } else {
                paths.append("\(path):number")
            }
            return paths
        }

        if value is String {
            paths.append("\(path):string")
            return paths
        }

        paths.append("\(path):unknown")
        return paths
    }

    fileprivate static func csvHeader(_ csv: String) -> [String] {
        csv.components(separatedBy: "\n")
            .first?
            .components(separatedBy: ",") ?? []
    }

    fileprivate static func csvRowContracts(_ csv: String) -> [CSVRowContract] {
        csv.components(separatedBy: "\n")
            .dropFirst()
            .filter { !$0.isEmpty }
            .map { line in
                let columns = line.components(separatedBy: ",")
                let category = columns.count > 1 ? columns[1] : ""
                let metric = columns.count > 2 ? columns[2] : ""
                let value = columns.count > 3 ? columns[3] : ""
                let unit = columns.count > 4 ? columns[4] : ""
                let timestamp = columns.count > 5 ? columns[5] : ""

                // Capture metadata values that are schema-identifying but omit the
                // schema_version value itself so bumping the integer does not change
                // the fingerprint payload.
                let metadataValue = category == "Metadata" && metric != "schema_version" ? value : nil

                return CSVRowContract(
                    category: category,
                    metric: metric,
                    unit: unit,
                    hasTimestamp: !timestamp.isEmpty,
                    metadataValue: metadataValue
                )
            }
            .sorted()
    }

    @MainActor
    private static func dataDictionaryEntries(using customization: FormatCustomization) -> [DataDictionaryEntrySignature] {
        // The v8 schema contract includes the optional provider dictionary
        // rows; pin them regardless of this host build's WHOOP rollout flag.
        HealthMetricDataDictionary.entries(using: customization, includeProviderEntries: true)
            .map(DataDictionaryEntrySignature.init)
            .sorted()
    }
}

private struct AppleV12ExportSchemaSignatureSnapshot: Codable, Equatable {
    let schema: String
    let schemaVersion: Int
    let schemaProfile: String
    let fingerprint: String
    let payload: AppleV12ExportSchemaSignaturePayload

    @MainActor
    static func current() throws -> AppleV12ExportSchemaSignatureSnapshot {
        let payload = try AppleV12ExportSchemaSignaturePayload.current()
        let fingerprint = SHA256.hash(data: try ExportSchemaSignatureTestsEncoder.encode(payload))
            .map { String(format: "%02x", $0) }
            .joined()
        return AppleV12ExportSchemaSignatureSnapshot(
            schema: HealthMdExportSchema.identifier,
            schemaVersion: AppleDetailExpansionSchema.version,
            schemaProfile: AppleDetailExpansionSchema.profile,
            fingerprint: fingerprint,
            payload: payload
        )
    }
}

private struct AppleV12ExportSchemaSignaturePayload: Codable, Equatable {
    let schema: String
    let schemaProfile: String
    let markdownFrontmatterTopLevelKeys: [String]
    let obsidianBasesFrontmatterTopLevelKeys: [String]
    let markdownDetailSampleStructure: [String]
    let jsonShapePaths: [String]
    let csvHeader: [String]
    let csvRowContracts: [CSVRowContract]

    @MainActor
    static func current() throws -> AppleV12ExportSchemaSignaturePayload {
        let metric = ExportSchemaSignatureFixtures.metricCustomization
        let day = ExportFixtures.appleV12DetailDay
        let markdown = day.toMarkdown(customization: metric)
        let csv = day.toCSV(customization: metric)
        return AppleV12ExportSchemaSignaturePayload(
            schema: HealthMdExportSchema.identifier,
            schemaProfile: AppleDetailExpansionSchema.profile,
            markdownFrontmatterTopLevelKeys: ExportSchemaSignaturePayload.frontmatterTopLevelKeys(markdown),
            obsidianBasesFrontmatterTopLevelKeys: ExportSchemaSignaturePayload.frontmatterTopLevelKeys(
                day.toObsidianBases(customization: metric)
            ),
            markdownDetailSampleStructure: markdown.components(separatedBy: "\n").filter {
                $0.hasSuffix(" Detail Samples") || $0.hasPrefix("<summary>") && $0.contains("Detail Samples")
                    || $0.hasPrefix("| Start | End | Metric |") || $0.hasPrefix("|-------|-----|--------|")
            },
            jsonShapePaths: try ExportSchemaSignaturePayload.jsonShapePaths(day.toJSON(customization: metric)),
            csvHeader: ExportSchemaSignaturePayload.csvHeader(csv),
            csvRowContracts: ExportSchemaSignaturePayload.csvRowContracts(csv)
        )
    }
}

private struct CSVRowContract: Codable, Comparable, Equatable {
    let category: String
    let metric: String
    let unit: String
    let hasTimestamp: Bool
    let metadataValue: String?

    static func < (lhs: CSVRowContract, rhs: CSVRowContract) -> Bool {
        if lhs.category != rhs.category { return lhs.category < rhs.category }
        if lhs.metric != rhs.metric { return lhs.metric < rhs.metric }
        if lhs.unit != rhs.unit { return lhs.unit < rhs.unit }
        if lhs.hasTimestamp != rhs.hasTimestamp { return lhs.hasTimestamp.description < rhs.hasTimestamp.description }
        return (lhs.metadataValue ?? "") < (rhs.metadataValue ?? "")
    }
}

private struct DataDictionaryRollupSignature: Codable, Equatable {
    let primary: String
    let statistics: [String]
    let periods: [String]
    let preferredSource: String
    let nullHandling: String
    let weightedBy: String?
    let notes: String?

    init(_ rollup: HealthMetricRollupRule) {
        primary = rollup.primary
        statistics = rollup.statistics
        periods = rollup.periods
        preferredSource = rollup.preferredSource
        nullHandling = rollup.nullHandling
        weightedBy = rollup.weightedBy
        notes = rollup.notes
    }
}

private struct DataDictionaryEntrySignature: Codable, Comparable, Equatable {
    let key: String
    let canonicalKey: String
    let metricId: String
    let displayName: String
    let category: String
    let unit: String
    let healthKitIdentifier: String?
    let aggregation: String
    let dailyAggregation: String
    let healthKitAggregation: String
    let rollup: DataDictionaryRollupSignature
    let metricType: String

    init(_ entry: HealthMetricDataDictionaryEntry) {
        key = entry.key
        canonicalKey = entry.canonicalKey
        metricId = entry.metricId
        displayName = entry.displayName
        category = entry.category
        unit = entry.unit
        healthKitIdentifier = entry.healthKitIdentifier
        aggregation = entry.aggregation
        dailyAggregation = entry.dailyAggregation
        healthKitAggregation = entry.healthKitAggregation
        rollup = DataDictionaryRollupSignature(entry.rollup)
        metricType = entry.metricType
    }

    static func < (lhs: DataDictionaryEntrySignature, rhs: DataDictionaryEntrySignature) -> Bool {
        if lhs.key != rhs.key { return lhs.key < rhs.key }
        if lhs.canonicalKey != rhs.canonicalKey { return lhs.canonicalKey < rhs.canonicalKey }
        return lhs.metricId < rhs.metricId
    }
}

private enum ExportSchemaSignatureTestsEncoder {
    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(value)
    }
}
