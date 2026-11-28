#if DEBUG && (os(macOS) || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_DAILY_PREVIEW))
import Foundation
import HealthMdCoreRust
#if os(macOS)
import HealthMdJavaScriptHost
#endif
import os

/// Test-injected preview for a single synthetic operation, with no destination or publication access.
nonisolated struct AppleV11SyntheticDailyPreview: Sendable {
    enum Outcome: Equatable, Sendable { case selected, refused }
    typealias Semantics = @Sendable (Data, [Data]) async throws -> Data
    typealias Render = AppleV11SyntheticRangePreview.Render
    typealias MixedRender = @Sendable (String, String, @escaping @Sendable () -> Bool) async throws -> Data
    private static let maximumRequestBytes = 2 * 1024 * 1024
    private static let maximumResultBytes = 3 * 1024 * 1024
    private static let maximumMixedMessageBytes = 4 * 1024 * 1024

    let requestID: String
    let sessionID: String
#if os(macOS)
    var processSemantics: Semantics = AppleV11SyntheticRangePreview.processUsingJavaScriptCore
    var render: Render = Self.renderUsingJavaScriptCore
#else
    var processSemantics: Semantics = Self.processUsingHermes
    var render: Render = Self.renderUsingHermes
#endif
    var renderMixed: MixedRender?
    let record: @Sendable (Outcome) -> Void

    func admits(_ identity: AppleExportOperationIdentity, pin: AppleExportEnginePin) -> Bool {
        identity.requestID == requestID && identity.sessionID == sessionID
            && pin.hasExplicitWakeDateContracts
            && pin.registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion
            && pin.registrySHA256 == HealthMdWorkoutRangeRegistryContract.registrySHA256
    }

    func supportsRollups(_ periods: [HealthRollupPeriod], hasRange: Bool) -> Bool {
        if !hasRange { return periods.isEmpty }
        return periods == [.range] && renderMixed != nil
    }

    func plan(input: HealthMdRenderInputAdapter.EncodedInput, paths: [String: [String: String]],
              mediaByFormat: [String: String], pin: AppleExportEnginePin,
              mixedSemantic: Data? = nil) async throws -> NativeExportArtifactPlan? {
        let cancellation = OSAllocatedUnfairLock(initialState: false)
        let worker = Task.detached(priority: .utility) { () throws -> NativeExportArtifactPlan? in
            try Task.checkCancellation()
            guard let (request, formats) = try comparisonRequest(input: input, paths: paths, pin: pin,
                includesRange: mixedSemantic != nil) else { return nil }
            var expected = paths.keys.sorted().flatMap { owner in
                formats.compactMap { format -> (path: String, media: String)? in
                    guard let path = paths[owner]?[format], let media = mediaByFormat[format] else { return nil }
                    return (path, media)
                }
            }
            guard expected.count == formats.count * paths.count else { return nil }
            let check: @Sendable () -> Bool = { cancellation.withLock { $0 } }
            let bytes: Data
            if let mixedSemantic {
                guard let renderMixed,
                      let range = AppleV11SyntheticRangePreview.mixedRenderProjection(
                          configuration: input.configuration, semanticResult: mixedSemantic,
                          requestID: requestID, sessionID: sessionID, pin: pin
                      ) else { return nil }
                expected.append(contentsOf: range.artifacts)
                bytes = try await renderMixed(request, range.json, check)
                guard bytes.count <= Self.maximumMixedMessageBytes else { return nil }
            } else {
                bytes = try await render(request, check)
                guard bytes.count <= Self.maximumResultBytes else { return nil }
            }
            try Task.checkCancellation()
            let candidate = try AppleV11PreviewArtifactPlan.decode(bytes)
            guard candidate.schema == "healthmd.artifact_plan", candidate.profile == pin.profile,
                  candidate.artifactPlanVersion == pin.artifactPlanVersion, candidate.requestId == requestID,
                  candidate.sessionId == sessionID,
                  candidate.items.count == expected.count,
                  zip(candidate.items, expected).allSatisfy({ item, expected in
                      item.relativePath == expected.path && item.mediaType == expected.media && item.writeMode == "overwrite"
                  }) else { return nil }
            return try CoreArtifactPlanConverter.convert(candidate.makeCorePlan(), pin: pin)
        }
        return try await withTaskCancellationHandler {
            let plan = try await worker.value
            try Task.checkCancellation()
            return plan
        } onCancel: {
            cancellation.withLock { $0 = true }
            worker.cancel()
        }
    }

    private func comparisonRequest(input: HealthMdRenderInputAdapter.EncodedInput, paths: [String: [String: String]],
                                   pin: AppleExportEnginePin, includesRange: Bool) throws -> (String, [String])? {
        let keyNames = ["formats", "include_metadata", "group_by_category", "raw_capture_status",
                        "disabled_frontmatter_keys", "custom_frontmatter", "placeholder_frontmatter", "frontmatter", "markdown"]
        let maximum = Self.maximumRequestBytes
        // The native mixed frames carry range dictionary metadata and daily JSON
        // paths that the bounded daily projection drops before crossing the host.
        let maximumConfigurationBytes = includesRange ? 98_304 : 16_384
        let maximumNativeBatchBytes = includesRange ? 3 * 1024 * 1024 : maximum
        guard (1...31).contains(paths.count), (1...31).contains(input.batches.count),
              input.configuration.count <= maximumConfigurationBytes,
              input.batches.reduce(0, { $0 + $1.count }) <= maximumNativeBatchBytes,
              let config = try JSONSerialization.jsonObject(with: input.configuration) as? [String: Any],
              config["schema"] as? String == "healthmd.render_session_config",
              config["profile"] as? String == pin.profile, config["registry_sha256"] as? String == pin.registrySHA256,
              config["calendar_time_zone"] as? String == pin.calendarTimeZoneIdentifier,
              config["request_id"] as? String == requestID, config["session_id"] as? String == sessionID,
              config["write_mode"] as? String == "overwrite", config["api"] is NSNull,
              (includesRange ? config["rollups"] is [String: Any] : config["rollups"] is NSNull),
              let formats = config["formats"] as? [String], !formats.isEmpty,
              Set(formats).count == formats.count else { return nil }
        let formatSet = Set(formats)
        var days = [[String: Any]]()
        var seen = Set<String>()
        for (index, bytes) in input.batches.enumerated() {
            try Task.checkCancellation()
            guard let batch = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  batch["schema"] as? String == "healthmd.render_input",
                  batch["session_id"] as? String == sessionID, batch["batch_index"] as? Int == index,
                  batch["final_batch"] as? Bool == (index == input.batches.count - 1),
                  let rows = batch["days"] as? [[String: Any]] else { return nil }
            for row in rows {
                guard let owner = row["owner_date"] as? String, let dayPaths = paths[owner],
                      Set(dayPaths.keys) == formatSet, seen.insert(owner).inserted,
                      let documents = row["profile_documents"] as? [String: Any],
                      documents["markdown_body"] is NSNull, documents["csv_rows"] is NSNull,
                      let metrics = row["metrics"] as? [[String: Any]], row["daily_note"] is NSNull,
                      (row["extensions"] as? [Any])?.isEmpty == true,
                      (row["individual_entries"] as? [Any])?.isEmpty == true else { return nil }
                var presentation = row.filter { ["title", "archive_diagnostics", "bases_frontmatter_fields",
                                                 "bases_frontmatter_blocks", "native_details"].contains($0.key) }
                presentation["native_details"] = row["native_details"] ?? NSNull()
                presentation["metrics"] = metrics.map { $0.filter { $0.key != "json_path" } }
                days.append(["owner_date": owner, "paths": dayPaths, "presentation": presentation,
                             "json_root": formatSet.contains("json") ? (documents["json_root"] ?? NSNull()) : NSNull()])
            }
        }
        guard seen.count == paths.count else { return nil }
        let encoded = try JSONSerialization.data(withJSONObject: [
            "schema": "healthmd.apple_v11_daily_comparison", "interface_version": 2,
            "profile": pin.profile, "registry_sha256": pin.registrySHA256,
            "calendar_timezone": pin.calendarTimeZoneIdentifier, "write_mode": "overwrite",
            "request_id": requestID, "session_id": sessionID, "days": days,
            "presentation": config.filter { keyNames.contains($0.key) },
        ], options: [.sortedKeys, .withoutEscapingSlashes])
        guard encoded.count <= maximum, let request = String(data: encoded, encoding: .utf8) else { return nil }
        return (request, formats.sorted())
    }

#if os(macOS)
    static func renderMixedUsingJavaScriptCore(
        _ daily: String, _ range: String, _ checkingCancellation: @escaping @Sendable () -> Bool
    ) async throws -> Data {
        try HealthMdAppleV11MixedPlanHost.plan(dailyJSON: daily, rangeJSON: range, checkingCancellation: checkingCancellation)
    }

    private static func renderUsingJavaScriptCore(_ request: String, _ checkingCancellation: @Sendable () -> Bool) async throws -> Data {
        let host = try HealthMdAppleV11DailyJSONPlanHost()
        defer { host.close() }
        return try host.plan(requestJSON: request, checkingCancellation: checkingCancellation)
    }
#else
    static func processMixedUsingHermes(_ configuration: Data, _ batches: [Data]) async throws -> Data {
        try await AppleV11SyntheticRangePreview.processHermesSemantics(
            configuration, batches, using: HMDTypeScriptRegistryHost.syntheticAppleV11MixedSemanticsHost
        )
    }

    static func renderMixedUsingHermes(
        _ daily: String, _ range: String, _ checkingCancellation: @escaping @Sendable () -> Bool
    ) async throws -> Data {
        guard !checkingCancellation() else { throw CancellationError() }
        let frames = try JSONSerialization.data(withJSONObject: [daily, range], options: .withoutEscapingSlashes)
        guard frames.count <= Self.maximumMixedMessageBytes, let request = String(data: frames, encoding: .utf8),
              let host = HMDTypeScriptRegistryHost.syntheticAppleV11MixedPreviewHost() else {
            throw SyntheticAppleV11HermesHostError.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        return try await operation.execute(request)
    }

    private static func processUsingHermes(_ configuration: Data, _ batches: [Data]) async throws -> Data {
        try await AppleV11SyntheticRangePreview.processHermesSemantics(
            configuration, batches, using: HMDTypeScriptRegistryHost.syntheticAppleV11DailySemanticsHost
        )
    }

    private static func renderUsingHermes(_ request: String, _ checkingCancellation: @Sendable () -> Bool) async throws -> Data {
        guard !checkingCancellation() else { throw CancellationError() }
        guard let host = HMDTypeScriptRegistryHost.syntheticAppleV11DailyPreviewHost() else {
            throw SyntheticAppleV11HermesHostError.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        return try await operation.execute(request)
    }
#endif
}
#endif
