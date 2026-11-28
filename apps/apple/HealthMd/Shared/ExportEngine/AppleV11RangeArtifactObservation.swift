#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE)
import CryptoKit
import Foundation
import HealthMdCoreRust
import HealthMdJavaScriptHost

/// Compares opt-in Apple v11 render output or supplies the exact archived synthetic JSON plan.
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
        case nativeSleepWindow
        case archivedFullJSON(FullJSONMode)

        var maximumResultBytes: Int {
            switch self {
            case .combined, .nativeSleepWindow: HealthMdAppleV11SleepRangeCombinedPlanHost.maximumResultBytes
            case .archivedFullJSON: HealthMdAppleV11FullJSONShadowHost.maximumResultBytes
            }
        }
    }

    private let scope: Scope
    private let render: Render
    private let record: Record

    init(
        requestJSON: String,
        render: @escaping Render = AppleV11RangeArtifactObservation.renderCombined,
        record: @escaping Record
    ) {
        scope = .combined(requestJSON: requestJSON)
        self.render = render
        self.record = record
    }

    init(
        nativeSleepWindowRender render: @escaping Render = AppleV11RangeArtifactObservation.renderCombined,
        record: @escaping Record
    ) {
        scope = .nativeSleepWindow
        self.render = render
        self.record = record
    }

    private static func renderCombined(_ request: String, _ checkingCancellation: @Sendable () -> Bool) throws -> Data {
        let host = try HealthMdAppleV11SleepRangeCombinedPlanHost()
        defer { host.close() }
        return try host.plan(requestJSON: request, checkingCancellation: checkingCancellation)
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
        case .nativeSleepWindow:
            comparison = NativeSleepWindow.comparison(from: incumbent, configuration: configuration,
                semanticResult: semanticResult)
        case .archivedFullJSON:
            comparison = admittedFullJSON(from: incumbent, configuration: configuration,
                semanticResult: semanticResult, batches: batches)
        }
        guard let comparison else {
            record(.declinedScope)
            return
        }
        guard !checkingCancellation() else {
            record(.cancelled)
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

/// Projects only the settings and daily facts used by the supported rollup. Rust has
/// validated the input frames and remains the source of the returned artifact plan.
private nonisolated enum NativeSleepWindow {
    private enum Presentation {
        case app
        case retainedFixture
    }

    private static let profile = "apple_health_data_v11"
    private static let registry = "709df0ae9f583e82627bc5439c4385905a5d85000e4322a0384cfe96b35a8f78"
    private static let sleepKey = "sleep_total_hours"
    private static let nativeNotes =
        "Sum the daily values in the period. Daily averages divide by days with data, not calendar days."
    private static let formats = ["csv", "json", "markdown", "obsidian_bases"]

    static func comparison(
        from plan: CoreArtifactPlan, configuration: Data, semanticResult: Data
    ) -> (String, ArraySlice<CoreArtifactPlanItem>)? {
        guard plan.schema == "healthmd.artifact_plan", plan.artifactPlanVersion == 2, plan.profile == .appleHealthDataV11,
              configuration.count <= 8_192, semanticResult.count <= 65_536,
              let config = object(configuration), let semantic = object(semanticResult),
              config["schema"] as? String == "healthmd.render_session_config",
              config["profile"] as? String == profile, config["registry_sha256"] as? String == registry,
              ["render_input_version", "artifact_plan_version", "canonical_model_version",
               "registry_version", "profile_revision", "render_profile_revision"].allSatisfy({ config[$0] as? Int == 2 }),
              config["request_id"] as? String == plan.requestId, config["session_id"] as? String == plan.sessionId,
              let calendar = config["calendar_time_zone"] as? String, ["UTC", "America/New_York"].contains(calendar),
              config["unit_system"] as? String == "metric", config["write_mode"] as? String == "overwrite",
              let requestedFormats = config["formats"] as? [String], requestedFormats.sorted() == formats,
              config["api"] is NSNull,
              let paths = config["paths"] as? [String: Any],
              let base = paths["base_directory"] as? String, ["", "Health", "health"].contains(base),
              let rollupDirectory = paths["rollup_directory"] as? String, ["Rollups", "rollups"].contains(rollupDirectory),
              paths["bases_suffix"] as? String == "-bases",
              let folders = paths["format_folders"] as? [String: String],
              folders.keys.sorted() == formats, folders.values.allSatisfy(\.isEmpty),
              let rollups = config["rollups"] as? [String: Any],
              let generatedAt = rollups["generated_at"] as? String,
              let metrics = rollups["metrics"] as? [String: [String: Any]], metrics.count == 1,
              let metric = metrics[sleepKey], let presentation = admittedPresentation(metric),
              let range = range(from: semantic, sessionID: plan.sessionId, calendar: calendar) else { return nil }

        let period = range.start + "_to_" + range.end
        let prefix = [base, rollupDirectory, "Range", period].filter { !$0.isEmpty }.joined(separator: "/")
        let artifacts = plan.items.suffix(4)
        guard artifacts.map(\.relativePath) == [".csv", ".json", ".md", "-bases.md"].map({ prefix + $0 }),
              artifacts.map(\.mediaType) == ["text/csv; charset=utf-8", "application/json",
                "text/markdown; charset=utf-8", "text/markdown; charset=utf-8"],
              artifacts.allSatisfy({ $0.writeMode == .overwrite && $0.content.count <= 4_096
                  && $0.byteCount == UInt64($0.content.count) }) else { return nil }

        var request: [String: Any] = [
            "schema": "healthmd.apple_v11_sleep_range_combined_comparison", "interface_version": 2,
            "profile": profile, "registry_version": 2, "registry_sha256": registry,
            "profile_revision": 2, "render_profile_revision": 2, "calendar_timezone": calendar, "timestamp_timezone": "UTC",
            "sleep_day_attribution": "morning_ends", "sleep_owner_day_rule": "session_end_date", "sleep_interval_clipping": "none",
            "unit_system": "metric", "base_directory": base, "rollup_directory": rollupDirectory,
            "format_directory": "", "write_mode": "overwrite", "request_id": plan.requestId, "session_id": plan.sessionId,
            "start_date": range.start, "end_date": range.end, "generated_at": generatedAt, "source_days": range.days,
        ]
        if presentation == .app { request["presentation"] = "native_sleep_total" }
        guard let bytes = try? JSONSerialization.data(withJSONObject: request, options: .withoutEscapingSlashes),
              bytes.count <= HealthMdAppleV11SleepRangeCombinedPlanHost.maximumRequestBytes,
              let requestJSON = String(data: bytes, encoding: .utf8) else { return nil }
        return (requestJSON, artifacts)
    }

    private static func admittedPresentation(_ presentation: [String: Any]) -> Presentation? {
        guard presentation["key"] as? String == sleepKey, presentation["canonical_key"] as? String == sleepKey,
              presentation["display_name"] as? String == "Total Sleep", presentation["category"] as? String == "Sleep",
              presentation["unit"] as? String == "hours" else { return nil }
        let order = presentation["statistic_order"] as? [String]
        if order == ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"],
           presentation["notes"] as? String == nativeNotes { return .app }
        if order == ["daily_average", "minimum", "maximum"], presentation["notes"] is NSNull { return .retainedFixture }
        return nil
    }

    private static func range(
        from semantic: [String: Any], sessionID: String, calendar: String
    ) -> (start: String, end: String, days: [[String: Any]])? {
        guard semantic["schema"] as? String == "healthmd.semantic_result",
              semantic["state"] as? String == "completed", semantic["profile"] as? String == profile,
              semantic["registry_sha256"] as? String == registry, semantic["session_id"] as? String == sessionID,
              ["semantic_input_version", "canonical_model_version", "profile_revision"].allSatisfy({ semantic[$0] as? Int == 2 }),
              let rollups = semantic["rollups"] as? [[String: Any]], rollups.count == 1, let rollup = rollups.first,
              rollup["period"] as? String == "range", rollup["calendar_time_zone"] as? String == calendar,
              let start = civilDate(rollup["start_date"]), let end = civilDate(rollup["end_date"]),
              boundedDates(start: start, end: end),
              let sources = rollup["source_dates"] as? [String], (1...31).contains(sources.count),
              sources == sources.sorted(), Set(sources).count == sources.count,
              let values = rollup["values"] as? [[String: Any]], values.count == 1, let total = values.first,
              total["output_key"] as? String == sleepKey, total["rule"] as? String == "sum",
              let days = semantic["days"] as? [[String: Any]], days.count == sources.count else { return nil }

        var populated = 0
        var projected: [[String: Any]] = []
        for (day, source) in zip(days, sources) {
            guard civilDate(day["owner_date"]) == source, start <= source, source <= end,
                  let metrics = day["values"] as? [[String: Any]], metrics.count <= 1 else { return nil }
            var bits: Any = NSNull()
            if let metric = metrics.first {
                guard metric["output_key"] as? String == sleepKey,
                      let value = metric["value"] as? [String: Any], value["value_type"] as? String == "number",
                      let unit = value["unit"] as? [String: String], unit["id"] == "hour",
                      let number = value["number"] as? [String: String], number["representation"] == "binary64",
                      let hex = number["bits"], hex.utf8.count == 16, let binary = UInt64(hex, radix: 16),
                      hex == String(format: "%016llx", binary) else { return nil }
                let hours = Double(bitPattern: binary)
                guard hours > 0, hours <= 48, (hours * 4).rounded() == hours * 4 else { return nil }
                bits = hex
                populated += 1
            }
            projected.append(["owner_date": source, "sleep_total_hours_bits": bits])
        }
        guard populated > 0, total["days_counted"] as? Int == populated else { return nil }
        return (start, end, projected)
    }

    private static func object(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func civilDate(_ value: Any?) -> String? {
        guard let text = value as? String, text.utf8.count == 10,
              text.range(of: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", options: .regularExpression) != nil else { return nil }
        return text
    }

    private static func boundedDates(start: String, end: String) -> Bool {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate]
        guard let first = formatter.date(from: start), let last = formatter.date(from: end),
              formatter.string(from: first) == start, formatter.string(from: last) == end else { return false }
        let interval = last.timeIntervalSince(first)
        return interval >= 0 && interval < 31 * 86_400
    }
}
#endif
