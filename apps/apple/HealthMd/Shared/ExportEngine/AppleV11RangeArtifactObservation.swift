#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
import CryptoKit
import Foundation
import HealthMdCoreRust
import HealthMdJavaScriptHost

/// Compares sealed synthetic Apple v11 artifacts or supplies the exact archived JSON plan.
nonisolated struct AppleV11RangeArtifactObservation: Sendable {
    enum Outcome: Equatable, Sendable {
        case declinedScope, matched, mismatch, unavailable, cancelled, selectedSyntheticPlan
    }

    enum FullJSONMode: Sendable {
        case compare
        case selectSyntheticPlan
    }

    typealias Render = @Sendable (String, @Sendable () -> Bool) throws -> Data
    typealias Record = @Sendable (Outcome) -> Void

    private enum Scope: Sendable {
        case combined(requestJSON: String)
        case archivedFullJSON(FullJSONMode)

        var maximumResultBytes: Int {
            switch self {
            case .combined: HealthMdAppleV11SleepRangeCombinedPlanHost.maximumResultBytes
            case .archivedFullJSON: HealthMdAppleV11FullJSONShadowHost.maximumResultBytes
            }
        }
    }

    private let scope: Scope
    let render: Render
    let record: Record

    init(
        requestJSON: String,
        render: @escaping Render = { request, checkingCancellation in
            let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
            defer { host.close() }
            return try host.plan(requestJSON: request, checkingCancellation: checkingCancellation)
        },
        record: @escaping Record
    ) {
        scope = .combined(requestJSON: requestJSON)
        self.render = render
        self.record = record
    }

    init(
        fullJSONMode: FullJSONMode = .compare,
        fullJSONRender render: @escaping Render = { request, checkingCancellation in
            let host = try HealthMdAppleV11FullJSONShadowHost()
            defer { host.close() }
            return try host.plan(requestJSON: request, checkingCancellation: checkingCancellation)
        },
        record: @escaping Record
    ) {
        scope = .archivedFullJSON(fullJSONMode)
        self.render = render
        self.record = record
    }

    /// Available only by injection and only for the archived, digest-bound synthetic frames.
    func selectSyntheticPlan(
        configuration: Data,
        semanticResult: Data,
        batches: [Data],
        checkingCancellation: @Sendable () -> Bool
    ) throws -> CoreArtifactPlan? {
        guard case .archivedFullJSON(.selectSyntheticPlan) = scope else { return nil }
        do {
            try Self.checkCancellation(checkingCancellation)
            guard let request = Self.fullJSONRequest(
                configuration: configuration, semanticResult: semanticResult, batches: batches
            ) else {
                record(.declinedScope)
                return nil
            }
            let bytes = try render(request, checkingCancellation)
            try Self.checkCancellation(checkingCancellation)
            guard bytes.count == 6_210,
                  Self.hex(SHA256.hash(data: bytes)) ==
                    "661f3b3ef8dd360d5c5938365888e89d5e2fb775948a920cfea18c9956970412" else {
                record(.mismatch)
                return nil
            }
            let plan = try Self.decodeCandidate(bytes).makeFullJSONPlan()
            try Self.checkCancellation(checkingCancellation)
            record(.selectedSyntheticPlan)
            return plan
        } catch {
            if error is CancellationError || checkingCancellation() {
                record(.cancelled)
                throw CancellationError()
            }
            record(.unavailable)
            return nil
        }
    }

    func observe(
        _ incumbent: CoreArtifactPlan,
        configuration: Data,
        semanticResult: Data,
        batches: [Data],
        checkingCancellation: @Sendable () -> Bool
    ) {
        if case .archivedFullJSON(.selectSyntheticPlan) = scope { return }
        guard !checkingCancellation() else {
            record(.cancelled)
            return
        }
        let comparison: (request: String, artifacts: ArraySlice<CoreArtifactPlanItem>)?
        switch scope {
        case .combined(let request):
            comparison = admittedRange(from: incumbent, requestJSON: request).map { (request, $0) }
        case .archivedFullJSON:
            comparison = admittedFullJSON(from: incumbent, configuration: configuration,
                semanticResult: semanticResult, batches: batches)
        }
        guard let comparison else {
            record(.declinedScope)
            return
        }
        do {
            let bytes = try render(comparison.request, checkingCancellation)
            guard bytes.count <= scope.maximumResultBytes else {
                record(checkingCancellation() ? .cancelled : .unavailable)
                return
            }
            let candidate = try Self.decodeCandidate(bytes)
            if checkingCancellation() {
                record(.cancelled)
            } else {
                record(candidate.matches(incumbent, artifacts: comparison.artifacts) ? .matched : .mismatch)
            }
        } catch is CancellationError {
            record(.cancelled)
        } catch {
            record(checkingCancellation() ? .cancelled : .unavailable)
        }
    }

    private func admittedRange(from plan: CoreArtifactPlan, requestJSON: String) -> ArraySlice<CoreArtifactPlanItem>? {
        guard plan.schema == "healthmd.artifact_plan", plan.artifactPlanVersion == 2,
              plan.profile == .appleHealthDataV11, plan.items.count == 12,
              plan.requestId == "native-android-wake-date-render", plan.sessionId == "native-android-wake-date",
              requestJSON.utf8.prefix(901).count == 900,
              Self.hex(SHA256.hash(data: Data(requestJSON.utf8))) ==
                  "9513fa796e2f0c1fb51a932886c279340ee1bd2cf8fc7aa130bc8ae5db578b9e" else { return nil }

        let range = plan.items.suffix(4)
        let paths = [".csv", ".json", ".md", "-bases.md"].map {
            "health/rollups/Range/2026-10-31_to_2026-11-03" + $0
        }
        guard range.map(\.relativePath) == paths,
              range.map(\.mediaType) == ["text/csv; charset=utf-8", "application/json",
                                       "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"],
              range.map({ $0.content.count }) == [1_545, 2_112, 1_849, 1_253],
              range.allSatisfy({ $0.writeMode == .overwrite && $0.byteCount == UInt64($0.content.count) }) else { return nil }
        let digest = range.reduce(into: SHA256()) { $0.update(data: $1.content) }
        guard Self.hex(digest.finalize()) == "23455114a41b716b53ed8d7b95b6d8e881a3b1e0be0393ada599a24f3b64e0c3" else {
            return nil
        }
        return range
    }

    private func admittedFullJSON(
        from plan: CoreArtifactPlan, configuration: Data, semanticResult: Data, batches: [Data]
    ) -> (String, ArraySlice<CoreArtifactPlanItem>)? {
        guard plan.schema == "healthmd.artifact_plan", plan.artifactPlanVersion == 2,
              plan.profile == .appleHealthDataV11, plan.items.count == 3, plan.totalByteCount == 3_797,
              plan.requestId == "apple-v11-live-range-json-probe",
              plan.sessionId == "apple-v11-live-range-json-probe-session",
              let requestJSON = Self.fullJSONRequest(
                configuration: configuration, semanticResult: semanticResult, batches: batches
              ) else { return nil }

        let items = plan.items[...]
        guard items.map(\.relativePath) == ["Health/2026-11-01.json", "Health/2026-11-02.json",
                                           "Health/Rollups/Range/2026-10-31_to_2026-11-03.json"],
              items.map({ $0.content.count }) == [601, 480, 2_716],
              items.allSatisfy({ $0.writeMode == .overwrite && $0.mediaType == "application/json"
                  && $0.byteCount == UInt64($0.content.count) }) else { return nil }
        let digest = items.reduce(into: SHA256()) { $0.update(data: $1.content) }
        guard Self.hex(digest.finalize()) == "30a1509b93eb828b10c48b62577608af0e2dba2156b48a3280a02c50d4792e92" else {
            return nil
        }
        return (requestJSON, items)
    }

    private static func fullJSONRequest(configuration: Data, semanticResult: Data, batches: [Data]) -> String? {
        guard configuration.count == 1_617, semanticResult.count == 2_170, batches.count == 1,
              let batch = batches.first, batch.count == 3_919,
              let configJSON = String(data: configuration, encoding: .utf8),
              let semanticJSON = String(data: semanticResult, encoding: .utf8),
              let batchJSON = String(data: batch, encoding: .utf8),
              let request = try? JSONSerialization.data(withJSONObject: [configJSON, semanticJSON, batchJSON],
                  options: .withoutEscapingSlashes), request.count == 8_823,
              hex(SHA256.hash(data: request)) == "29a355ae9e853ea6495e106fc2ba3318344c155bc47be815a48f6ae3b0ff679f"
        else { return nil }
        return String(data: request, encoding: .utf8)
    }

    private static func checkCancellation(_ checkingCancellation: @Sendable () -> Bool) throws {
        if checkingCancellation() { throw CancellationError() }
    }

    private static func decodeCandidate(_ bytes: Data) throws -> Candidate {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(Candidate.self, from: bytes)
    }

    private static func hex(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }

    private struct Candidate: Decodable {
        struct Item: Decodable {
            let artifactId: String
            let relativePath: String
            let mediaType: String
            let writeMode: String
            let contentBase64: Data
            let byteCount: UInt64
            let sha256: String
        }

        let schema: String
        let artifactPlanVersion: UInt32
        let requestId: String
        let sessionId: String
        let profile: String
        let items: [Item]
        let totalByteCount: UInt64

        // The complete serialized result has already matched the archived Rust digest.
        func makeFullJSONPlan() -> CoreArtifactPlan {
            CoreArtifactPlan(
                schema: schema, artifactPlanVersion: artifactPlanVersion,
                requestId: requestId, sessionId: sessionId, profile: .appleHealthDataV11,
                items: items.map { item in
                    CoreArtifactPlanItem(
                        artifactId: item.artifactId, relativePath: item.relativePath, mediaType: item.mediaType,
                        writeMode: .overwrite, content: item.contentBase64, byteCount: item.byteCount, sha256: item.sha256
                    )
                },
                totalByteCount: totalByteCount
            )
        }

        func matches(_ incumbent: CoreArtifactPlan, artifacts: ArraySlice<CoreArtifactPlanItem>) -> Bool {
            schema == incumbent.schema && artifactPlanVersion == incumbent.artifactPlanVersion &&
                requestId == incumbent.requestId && sessionId == incumbent.sessionId && profile == "apple_health_data_v11" &&
                items.count == artifacts.count && totalByteCount == artifacts.reduce(0, { $0 + $1.byteCount }) &&
                zip(items, artifacts).allSatisfy { item, native in
                    item.artifactId == native.artifactId && item.relativePath == native.relativePath &&
                        item.mediaType == native.mediaType && item.writeMode == "overwrite" &&
                        item.contentBase64 == native.content && item.byteCount == native.byteCount && item.sha256 == native.sha256
                }
        }
    }
}
#endif
