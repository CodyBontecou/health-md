#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
import CryptoKit
import Foundation
import HealthMdCoreRust
import HealthMdJavaScriptHost

/// Compares the retained synthetic range against the four ordered Rust rollup artifacts.
nonisolated struct AppleV11RangeArtifactObservation: Sendable {
    enum Outcome: Equatable, Sendable {
        case declinedScope, matched, mismatch, unavailable, cancelled
    }

    typealias Render = @Sendable (String, @Sendable () -> Bool) throws -> Data
    typealias Record = @Sendable (Outcome) -> Void

    let requestJSON: String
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
        self.requestJSON = requestJSON
        self.render = render
        self.record = record
    }

    func observe(_ incumbent: CoreArtifactPlan, checkingCancellation: @Sendable () -> Bool) {
        guard !checkingCancellation() else {
            record(.cancelled)
            return
        }
        guard let range = admittedRange(from: incumbent) else {
            record(.declinedScope)
            return
        }
        do {
            let bytes = try render(requestJSON, checkingCancellation)
            guard bytes.count <= HealthMdAppleV11SleepRangeCombinedPlanHost.maximumResultBytes else {
                record(checkingCancellation() ? .cancelled : .unavailable)
                return
            }
            let decoder = JSONDecoder()
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            let candidate = try decoder.decode(Candidate.self, from: bytes)
            if checkingCancellation() {
                record(.cancelled)
            } else {
                record(candidate.matches(incumbent, range: range) ? .matched : .mismatch)
            }
        } catch is CancellationError {
            record(.cancelled)
        } catch {
            record(checkingCancellation() ? .cancelled : .unavailable)
        }
    }

    private func admittedRange(from plan: CoreArtifactPlan) -> ArraySlice<CoreArtifactPlanItem>? {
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

        func matches(_ incumbent: CoreArtifactPlan, range: ArraySlice<CoreArtifactPlanItem>) -> Bool {
            schema == incumbent.schema && artifactPlanVersion == incumbent.artifactPlanVersion &&
                requestId == incumbent.requestId && sessionId == incumbent.sessionId && profile == "apple_health_data_v11" &&
                items.count == range.count && totalByteCount == 6_759 && zip(items, range).allSatisfy { item, native in
                    item.artifactId == native.artifactId && item.relativePath == native.relativePath &&
                        item.mediaType == native.mediaType && item.writeMode == "overwrite" &&
                        item.contentBase64 == native.content && item.byteCount == native.byteCount && item.sha256 == native.sha256
                }
        }
    }
}
#endif
