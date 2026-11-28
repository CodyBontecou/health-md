import CryptoKit
import Foundation
import Testing
@testable import HealthMdJavaScriptHost

private struct MaintainedSleepRangeCorpus: Decodable {
    struct Step: Decodable {
        let op: String
        let json: String
        let cancelled: Bool?
        let cancel_after_probe: Int?
        var payload: Data { Data(json.utf8) }
    }

    struct Reply: Decodable {
        struct Failure: Decodable { let code: String }
        let ok: Bool
        let bytes_base64: String?
        let byte_count: Int?
        let sha256: String?
        let error: Failure?
    }

    struct Scenario: Decodable {
        let name: String
        let steps: [Step]
        let results: [Reply]
    }

    let cases: [Scenario]

    static func read(
        resource: String = "apple-v11-sleep-range-session-host-oracle-v1",
        sha256: String = "05ad854dc84f02b1c5f0d5d73c5b39240d7e863d1b930edc516a6190d6bf66da"
    ) throws -> Self {
        let fixture = try #require(Bundle.module.url(
            forResource: resource, withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: fixture)
        try #require(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == sha256)
        return try JSONDecoder().decode(Self.self, from: bytes)
    }
}

@Test func maintainedAppleV11SleepHostMatchesCurrentRegistryOnUTC() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-sleep-range-utc-registry3-oracle-v1",
        sha256: "92feef554033dfd13d783271bbf2045734dc6531a605a5ed48ad8103d00ef0eb"
    )
    try #require(corpus.cases.map { $0.steps.count - 1 } == [2, 3, 31])
    for scenario in corpus.cases {
        let configuration = try #require(scenario.steps.first)
        try #require(configuration.op == "semantic_open" && scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: configuration.payload)
        defer { host.close() }
        if scenario.name == "precision-gaps" {
            let first = scenario.steps[1].json
            let tooLong = first.replacingOccurrences(of: "4048000000000000", with: "4048800000000000")
            try #require(tooLong != first)
            #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                try host.accept(Data(tooLong.utf8))
            }
        }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let bytes = try host.accept(step.payload)
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11SleepHostMatchesNamedZoneOffsets() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-sleep-range-named-zones-registry3-oracle-v1",
        sha256: "649284c861d928e81cdfd36af5187be963ae4bdd17aee5449864e16ab93d1205"
    )
    try #require(corpus.cases.map(\.name) == [
        "foundation-gmt", "new-york-fold", "new-york-gap", "lord-howe-half-hour", "kathmandu-quarter-hour",
    ])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == 4 && scenario.results.count == 4)
        let config = scenario.steps[0]
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: config.payload)
        defer { host.close() }
        if scenario.name == "new-york-fold" {
            let badZone = config.json.replacingOccurrences(of: "America/New_York", with: "America/Invalid")
            #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                try HealthMdAppleV11SleepRangeSessionHost(configuration: Data(badZone.utf8))
            }
        }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            if scenario.name == "new-york-fold", step.json.contains("-14400") {
                let conflicting = step.json.replacingOccurrences(of: "-14400", with: "-18000")
                #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                    try host.accept(Data(conflicting.utf8))
                }
            }
            let bytes = try host.accept(step.payload)
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11SleepHostPreservesDisabledOutputFiltering() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-sleep-range-disabled-output-oracle-v1",
        sha256: "f226851fd3da530c4695d9e47352e2b92869a3cca9f9ca911a6f7d29bbfbffcb"
    )
    try #require(corpus.cases.map(\.name) == ["disabled-populated", "disabled-empty", "disabled-cancelled"])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == 4 && scenario.results.count == 4)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11SleepHostMatchesRegistry3DurationCohort() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-sleep-duration-cohort-registry3-oracle-v1",
        sha256: "b1e74748b02833fb538ed0c72b87afe47e932bfc8349850aca58a5909d744dae"
    )
    try #require(corpus.cases.map(\.name) == [
        "all-six-31-days", "mixed-filtering-and-empty-owner", "cancelled-after-mixed-filtering",
    ])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        if scenario.name == "all-six-31-days" {
            try #require(scenario.steps.count == 32 && (scenario.results.last?.byte_count ?? 0) > 16_384)
            let first = scenario.steps[1].json
            let badLastOrdinal = first.replacingOccurrences(of: "\"source_ordinal\":\"6\"", with: "\"source_ordinal\":\"5\"")
            try #require(badLastOrdinal != first)
            #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                try host.accept(Data(badLastOrdinal.utf8))
            }
        }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11SleepHostMatchesClockRoundsAndCancellation() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-sleep-clock-registry3-oracle-v1",
        sha256: "3b399528b93f7e6430011537337937c6467323d01970f744152ebc44000cc1c5"
    )
    try #require(corpus.cases.map(\.name) == [
        "all-eight-31-days", "clock-only-named-fold", "sleep-clock-filtered-cancel",
    ])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        if scenario.name == "all-eight-31-days" {
            let first = scenario.steps[1].json
            try #require(first.utf8.count > 4_096)
            let negativeZero = first.replacingOccurrences(of: "\"bits\":\"0000000000000000\"",
                with: "\"bits\":\"8000000000000000\"")
            try #require(negativeZero != first)
            #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                try host.accept(Data(negativeZero.utf8))
            }
        }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11RangeSessionMatchesNativeWorkoutFacts() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(
        resource: "apple-v11-workout-native-session-registry3-oracle-v1",
        sha256: "3440e79462abe8c41d4ccee014641736d435cb47946f8c61590348e0d04970ce"
    )
    try #require(corpus.cases.map(\.name) == [
        "mixed-sleep-workouts-31-days", "workout-only-named-fold", "mixed-workout-cancellation",
    ])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        if scenario.name == "mixed-sleep-workouts-31-days" {
            let first = scenario.steps[1]
            try #require(first.payload.count > 6_144 && (scenario.results.last?.byte_count ?? 0) > 131_072)
            var batch = try #require(JSONSerialization.jsonObject(with: first.payload) as? [String: Any])
            var records = try #require(batch["records"] as? [[String: Any]])
            let weighted = try #require(records.firstIndex { $0["output_key"] as? String == "workout_avg_heart_rate" })
            records[weighted]["weight"] = ["bits": "0000000000000000", "representation": "binary64"]
            batch["records"] = records
            #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                try host.accept(JSONSerialization.data(withJSONObject: batch))
            }
        }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11RangeSessionMatchesActivityAndProvenance() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(resource: "apple-v11-activity-range-semantic-oracle-v1",
        sha256: "4de1bc5fb4dce2089d61b7d65704ea1fae7d101e4960b1488cea4bc89a1f1519")
    try #require(corpus.cases.map(\.name) == ["activity-mixed-week", "activity-only-fold", "activity-cancel-after-filtering"])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test(arguments: [
    ("apple-v11-cardiorespiratory-range-semantic-oracle-v1", "67081b018110d25c2914de4bd037fe18312d4e38fcc9ee02c7876d561c97e0d8", 4),
    ("apple-v11-numeric-range-semantic-oracle-v1", "ec7ca08c22f0bce3e9dbcda01d34b4461d35d6c4a1050fd32088203b5bb7b2e4", 5),
    ("apple-v11-symptoms-other-range-semantic-oracle-v1", "1ccd57cb04a1998c17a414b16abd696e70398a94f5496f38e40443958a9a5ed3", 3),
    ("apple-v11-complete-range-semantic-oracle-v1", "78d0b996a55bc8ccb7a9866e2424b0f440708da966355f5ab46ca7e3e617da78", 3),
])
func maintainedAppleV11RangeSessionMatchesRegistry3SummaryMetrics(resource: String, sha256: String, cases: Int) throws {
    let corpus = try MaintainedSleepRangeCorpus.read(resource: resource, sha256: sha256)
    try #require(corpus.cases.count == cases)
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch" && expected.ok)
            let cancelled = step.cancelled == true
            let bytes = try host.accept(step.payload, checkingCancellation: { cancelled })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
    }
}

@Test func maintainedAppleV11SessionMatchesDailyBatchesAndRetries() throws {
    let corpus = try MaintainedSleepRangeCorpus.read(resource: "apple-v11-daily-semantic-oracle-v1",
        sha256: "75d9cb14a8a17460a2624f714a1039474ad86f3635ab13dcd58a3f1db1b3cca2")
    try #require(corpus.cases.map(\.name) == [
        "daily-complete-split", "daily-fold-filtered", "daily-derived-bmi-split",
        "daily-empty", "daily-cancelled", "daily-duplicate-retry",
    ])
    for scenario in corpus.cases {
        try #require(scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: scenario.steps[0].payload)
        defer { host.close() }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            try #require(step.op == "semantic_batch")
            if !expected.ok {
                #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) {
                    try host.accept(step.payload)
                }
                continue
            }
            let bytes = try host.accept(step.payload, checkingCancellation: { step.cancelled == true })
            #expect(bytes.count == expected.byte_count)
            #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
        }
        let last = try #require(scenario.steps.last)
        #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.terminal) { try host.accept(last.payload) }
    }
}

private final class MaintainedSleepRangeProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    let threshold: Int

    init(threshold: Int) { self.threshold = threshold }

    func check() -> Bool {
        lock.withLock {
            count += 1
            return count >= threshold
        }
    }
}

@Test func maintainedAppleV11SleepHostPreservesMaximumPopulatedUTCRange() throws {
    struct Transcript: Decodable {
        let configuration: String
        let batches: [String]
        let response_sha256: [String]
        let final_result: String
    }
    let url = try #require(Bundle.module.url(
        forResource: "apple-v11-sleep-range-utc-31populated-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let bytes = try Data(contentsOf: url)
    try #require(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        == "98ddc2a4b8594b494dd430557325c9b902ad9d39622cce67c555150f6602374f")
    let transcript = try JSONDecoder().decode(Transcript.self, from: bytes)
    try #require(transcript.batches.count == 31 && transcript.response_sha256.count == 31)
    let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: Data(transcript.configuration.utf8))
    defer { host.close() }
    for (index, batch) in transcript.batches.enumerated() {
        let response = try host.accept(Data(batch.utf8))
        #expect(SHA256.hash(data: response).map { String(format: "%02x", $0) }.joined()
            == transcript.response_sha256[index])
        if index == transcript.batches.count - 1 {
            #expect(response.count == 11_994)
            #expect(response == Data(transcript.final_result.utf8))
        }
    }
}

@Test func maintainedAppleV11SleepHostMatchesEachRetainedRustResponse() throws {
    let corpus = try MaintainedSleepRangeCorpus.read()
    try #require(corpus.cases.count == 7)
    for scenario in corpus.cases {
        let configuration = try #require(scenario.steps.first)
        try #require(configuration.op == "semantic_open" && scenario.steps.count == scenario.results.count)
        let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: configuration.payload)
        defer { host.close() }
        for (step, expected) in zip(scenario.steps.dropFirst(), scenario.results.dropFirst()) {
            if expected.ok {
                let encoded = try #require(expected.bytes_base64)
                let rust = try #require(Data(base64Encoded: encoded))
                let bytes: Data
                if let threshold = step.cancel_after_probe {
                    let probe = MaintainedSleepRangeProbe(threshold: threshold)
                    bytes = try host.accept(step.payload, checkingCancellation: { probe.check() })
                } else if step.cancelled == true {
                    let cancellation = HealthMdAppleV11SleepRangeCancellation()
                    cancellation.cancel()
                    bytes = try host.accept(step.payload, cancellation: cancellation)
                } else {
                    bytes = try host.accept(step.payload)
                }
                #expect(bytes == rust)
                #expect(bytes.count == expected.byte_count)
                #expect(SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() == expected.sha256)
            } else {
                let code = try #require(expected.error?.code)
                let failure = try #require(HealthMdAppleV11SleepRangeSessionHostError(rawValue: code))
                #expect(throws: failure) { try host.accept(step.payload) }
            }
        }
    }
}

@Test func maintainedAppleV11SleepHostRefusesInvalidAuthorityAndIsPermanentlyClosed() throws {
    let corpus = try MaintainedSleepRangeCorpus.read()
    let archived = try #require(corpus.cases.first { $0.name == "archived-f" })
    try #require(archived.steps.count == 3)
    let original = archived.steps[0].json
    let changedRegistry = original.replacingOccurrences(of: #""registry_version":2"#, with: #""registry_version":3"#)
    let wrongProfile = original.replacingOccurrences(of: "apple_health_data_v11", with: "apple_health_data_v12")
    for config in [changedRegistry, wrongProfile] {
        #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedAuthority) {
            try HealthMdAppleV11SleepRangeSessionHost(configuration: Data(config.utf8))
        }
    }
    #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.requestTooLarge) {
        try HealthMdAppleV11SleepRangeSessionHost(configuration: Data(repeating: 0x61, count: 131_073))
    }
    let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: archived.steps[0].payload)
    #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.invalidRequest) { try host.accept(Data([0xff])) }
    let prefixed = Data([0xef, 0xbb, 0xbf]) + archived.steps[1].payload
    #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.unsupportedScope) { try host.accept(prefixed) }
    #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.requestTooLarge) {
        try host.accept(Data(repeating: 0x61, count: 131_073))
    }
    let exactProcessing = try #require(archived.results[1].bytes_base64)
    #expect(try host.accept(archived.steps[1].payload) == Data(base64Encoded: exactProcessing))
    host.close()
    host.close()
    #expect(throws: HealthMdAppleV11SleepRangeSessionHostError.closed) { try host.accept(archived.steps[2].payload) }
}

@Test func maintainedAppleV11SleepHostSerializesConcurrentBatchAcceptance() async throws {
    let corpus = try MaintainedSleepRangeCorpus.read()
    let archived = try #require(corpus.cases.first { $0.name == "archived-f" })
    try #require(archived.steps.count == 3)
    let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: archived.steps[0].payload)
    defer { host.close() }
    let batch = archived.steps[1].payload
    func attempt() async -> Result<Data, HealthMdAppleV11SleepRangeSessionHostError> {
        do { return .success(try host.accept(batch)) }
        catch let error as HealthMdAppleV11SleepRangeSessionHostError { return .failure(error) }
        catch { return .failure(.invalidResult) }
    }
    async let first = attempt()
    async let second = attempt()
    let results = await [first, second]
    let accepted = results.compactMap { try? $0.get() }
    let failures = results.compactMap { item -> HealthMdAppleV11SleepRangeSessionHostError? in
        if case let .failure(error) = item { return error }
        return nil
    }
    let expected = try #require(archived.results[1].bytes_base64.flatMap { Data(base64Encoded: $0) })
    #expect(accepted == [expected])
    #expect(failures == [.invalidSequence])
    let completed = try #require(archived.results[2].bytes_base64.flatMap { Data(base64Encoded: $0) })
    #expect(try host.accept(archived.steps[2].payload) == completed)
}
