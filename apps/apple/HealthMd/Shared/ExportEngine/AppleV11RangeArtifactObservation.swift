#if DEBUG && (os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE || (os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW))
import Foundation
import HealthMdCoreRust
import os
#if os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE
import CryptoKit
import HealthMdJavaScriptHost
#endif

nonisolated enum AppleV11RangePreviewOutcome: Equatable, Sendable {
    case declinedScope, matched, mismatch, unavailable, cancelled, selectedSyntheticPlan
}

#if os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE
/// Compares opt-in Apple v11 render output or supplies the exact archived synthetic JSON plan.
nonisolated struct AppleV11RangeArtifactObservation: Sendable {
    typealias Outcome = AppleV11RangePreviewOutcome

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

    fileprivate static func renderCombined(_ request: String, _ checkingCancellation: @Sendable () -> Bool) throws -> Data {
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
            let plan = try AppleV11PreviewArtifactPlan.decode(bytes).makeCorePlan()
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
            let candidate = try AppleV11PreviewArtifactPlan.decode(bytes)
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

    private static func hex(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }

}
#endif

nonisolated struct AppleV11PreviewArtifactPlan: Decodable {
    static func decode(_ bytes: Data) throws -> Self {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(Self.self, from: bytes)
    }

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

    // Callers either match the archived digest or pass the plan through native integrity validation.
    func makeCorePlan() -> CoreArtifactPlan {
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

/// Test-injected and scoped to one synthetic preview operation. The application never
/// installs this renderer by default, and only the range-only preview can call it.
nonisolated struct AppleV11SyntheticRangePreview: Sendable {
    private let requestID: String
    private let sessionID: String
    typealias Render = @Sendable (String, @Sendable () -> Bool) async throws -> Data
    typealias Semantics = @Sendable (Data, [Data]) async throws -> Data
    typealias Record = @Sendable (AppleV11RangePreviewOutcome) -> Void

    private let render: Render
    private let processSemantics: Semantics?
    private let record: Record

    init(requestID: String, sessionID: String, asyncRender: @escaping Render,
         processSemantics: Semantics? = nil, record: @escaping Record) {
        self.requestID = requestID
        self.sessionID = sessionID
        render = asyncRender
        self.processSemantics = processSemantics
        self.record = record
    }

    static func mixedRenderProjection(
        configuration: Data, semanticResult: Data, requestID: String, sessionID: String, pin: AppleExportEnginePin
    ) -> (json: String, artifacts: [(path: String, media: String)])? {
        guard let request = NativeSleepWindow.request(configuration: configuration, semanticResult: semanticResult),
              request.usesAppRollupPresentation, request.requestID == requestID, request.sessionID == sessionID,
              request.registryVersion == pin.registryVersion, request.registryDigest == pin.registrySHA256,
              request.calendar == pin.calendarTimeZoneIdentifier else { return nil }
        return (request.json, zip(request.paths, request.mediaTypes).map { (path: $0, media: $1) })
    }

#if os(macOS) || HEALTHMD_V11_F_OBSERVER_PROBE
    init(
        requestID: String,
        sessionID: String,
        render: @escaping AppleV11RangeArtifactObservation.Render = AppleV11RangeArtifactObservation.renderCombined,
        useTypeScriptSemantics: Bool = false,
        record: @escaping Record
    ) {
        self.init(requestID: requestID, sessionID: sessionID, asyncRender: { try render($0, $1) },
            processSemantics: useTypeScriptSemantics ? Self.processUsingJavaScriptCore : nil, record: record)
    }

    static func processUsingJavaScriptCore(_ configuration: Data, _ batches: [Data]) async throws -> Data {
        let cancellation = HealthMdAppleV11SleepRangeCancellation()
        let worker = Task.detached(priority: .utility) {
            try Task.checkCancellation()
            let host = try HealthMdAppleV11SleepRangeSessionHost(configuration: configuration)
            defer { host.close() }
            var result = Data()
            for batch in batches {
                try Task.checkCancellation()
                result = try host.accept(batch, cancellation: cancellation)
            }
            try Task.checkCancellation()
            return result
        }
        return try await withTaskCancellationHandler {
            try await worker.value
        } onCancel: {
            cancellation.cancel()
            worker.cancel()
        }
    }
#endif

    var usesTypeScriptSemantics: Bool { processSemantics != nil }

    func semanticResult(configuration: Data, batches: [Data], pin: AppleExportEnginePin,
                        registry: CoreMetricRegistrySnapshot) async throws -> Data? {
        try Task.checkCancellation()
        guard let processSemantics, pin.hasExplicitWakeDateContracts,
              pin.registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion,
              pin.registrySHA256 == HealthMdWorkoutRangeRegistryContract.registrySHA256,
              NativeSleepWindow.admitsCalendar(pin.calendarTimeZoneIdentifier, registryVersion: pin.registryVersion),
              (1...31).contains(batches.count), batches.allSatisfy({ $0.count <= NativeSleepWindow.maximumSemanticFrameBytes }),
              configuration.count <= 8_192, var config = NativeSleepWindow.object(configuration),
              config["session_id"] as? String == sessionID,
              config["calendar_time_zone"] as? String == pin.calendarTimeZoneIdentifier,
              let selectedKeys = NativeSleepWindow.selectedRangeKeys(config),
              registry.registryVersion == pin.registryVersion, registry.registrySha256 == pin.registrySHA256,
              registry.profileId == pin.profile,
              let disabled = config["disabled_output_keys"] as? [String], Set(disabled).count == disabled.count,
              Set(disabled).isSubset(of: Set(registry.outputs.map(\.key))) else { return nil }
        // Project only the candidate's outputs. The original configuration remains the fallback input.
        config["disabled_output_keys"] = disabled.filter(NativeSleepWindow.supportsOutput)
        let expectedKeys = selectedKeys.subtracting(disabled).sorted()
        guard let projected = try? JSONSerialization.data(withJSONObject: config, options: [.sortedKeys, .withoutEscapingSlashes]),
              projected.count <= NativeSleepWindow.maximumSemanticFrameBytes else { return nil }
        do {
            let result = try await processSemantics(projected, batches)
            try Task.checkCancellation()
            guard result.count <= NativeSleepWindow.maximumSemanticResultBytes, let semantic = NativeSleepWindow.object(result),
                  semantic["selected_output_keys"] as? [String] == expectedKeys else { return nil }
            return result
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            try Task.checkCancellation()
            return nil
        }
    }

    func plan(configuration: Data, semanticResult: Data, pin: AppleExportEnginePin,
              semanticInput: (configuration: Data, frames: [Data])? = nil) async throws -> NativeExportArtifactPlan? {
        let cancellation = OSAllocatedUnfairLock(initialState: false)
        let worker = Task.detached(priority: .utility) { () throws -> NativeExportArtifactPlan? in
            do {
                try Task.checkCancellation()
                if usesTypeScriptSemantics, let semanticInput,
                   try NativeSleepWindow.isCapturedEmptyRange(configuration: configuration, semanticResult: semanticResult,
                       semanticInput: semanticInput, requestID: requestID, sessionID: sessionID, pin: pin) {
                    let plan = try NativeExportArtifactPlan(artifactPlanVersion: pin.artifactPlanVersion,
                        requestID: requestID, sessionID: sessionID, profile: pin.coreProfile,
                        artifacts: [], totalByteCount: 0, pin: pin)
                    try Task.checkCancellation()
                    record(.selectedSyntheticPlan)
                    return plan
                }
                guard pin.hasExplicitWakeDateContracts,
                      let request = NativeSleepWindow.request(configuration: configuration, semanticResult: semanticResult),
                      request.usesAppRollupPresentation,
                      request.requestID == requestID, request.sessionID == sessionID,
                      request.registryVersion == pin.registryVersion, request.registryDigest == pin.registrySHA256,
                      request.calendar == pin.calendarTimeZoneIdentifier else {
                    record(.declinedScope)
                    return nil
                }
                let bytes = try await render(request.json, { cancellation.withLock { $0 } })
                try Task.checkCancellation()
                guard bytes.count <= NativeSleepWindow.maximumResultBytes else {
                    record(.mismatch)
                    return nil
                }
                let candidate = try AppleV11PreviewArtifactPlan.decode(bytes)
                guard request.admits(candidate) else {
                    record(.mismatch)
                    return nil
                }
                // The same native constructor verifies hashes, identities, byte counts and paths.
                let plan = try CoreArtifactPlanConverter.convert(candidate.makeCorePlan(), pin: pin)
                try Task.checkCancellation()
                record(.selectedSyntheticPlan)
                return plan
            } catch {
                if error is CancellationError || Task.isCancelled {
                    record(.cancelled)
                    throw CancellationError()
                }
                record(.unavailable)
                return nil
            }
        }
        return try await withTaskCancellationHandler {
            let result = try await worker.value
            try Task.checkCancellation()
            return result
        } onCancel: {
            cancellation.withLock { $0 = true }
            worker.cancel()
        }
    }
}

#if os(iOS) && targetEnvironment(simulator) && HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW
extension AppleV11SyntheticRangePreview {
    nonisolated static func processUsingHermes(_ configuration: Data, _ batches: [Data]) async throws -> Data {
        try await processHermesSemantics(configuration, batches, using: HMDTypeScriptRegistryHost.syntheticAppleV11SleepSemanticsHost)
    }

    nonisolated static func processHermesSemantics(
        _ configuration: Data, _ batches: [Data], using makeHost: () -> HMDTypeScriptRegistryHost?
    ) async throws -> Data {
        try Task.checkCancellation()
        guard let host = makeHost(),
              let config = String(data: configuration, encoding: .utf8) else {
            throw SyntheticAppleV11HermesHostError.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        guard try await operation.execute("open\n" + config) == Data("open".utf8) else {
            throw SyntheticAppleV11HermesHostError.unavailable
        }
        var result = Data()
        for batch in batches {
            try Task.checkCancellation()
            guard let frame = String(data: batch, encoding: .utf8) else {
                throw SyntheticAppleV11HermesHostError.unavailable
            }
            result = try await operation.execute("batch\n" + frame)
        }
        return result
    }

    nonisolated static func renderUsingHermes(_ request: String, _ checkingCancellation: @Sendable () -> Bool) async throws -> Data {
        guard !checkingCancellation() else { throw CancellationError() }
        guard let host = HMDTypeScriptRegistryHost.syntheticAppleV11RangePreviewHost() else {
            throw SyntheticAppleV11HermesHostError.unavailable
        }
        let operation = SyntheticAppleV11HermesOperation(host: host)
        defer { operation.close() }
        return try await operation.execute(request)
    }
}

enum SyntheticAppleV11HermesHostError: Error {
    case unavailable
}

/// The Objective-C facade owns the runtime and synchronizes callbacks. This queue orders the
/// initial call and cancellation while keeping execution off the main thread.
nonisolated final class SyntheticAppleV11HermesOperation: @unchecked Sendable {
    private let host: HMDTypeScriptRegistryHost
    private let worker = DispatchQueue(label: "md.health.synthetic-v11-preview", qos: .utility)
    private let cancelled = OSAllocatedUnfairLock(initialState: false)

    init(host: HMDTypeScriptRegistryHost) {
        self.host = host
    }

    func execute(_ request: String) async throws -> Data {
        try await withTaskCancellationHandler {
            let result: Data = try await withCheckedThrowingContinuation { continuation in
                worker.async { [self] in
                    guard !cancelled.withLock({ $0 }) else {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    host.executeRequest(request) { response, error in
                        if let error {
                            continuation.resume(throwing: error)
                        } else if let response {
                            continuation.resume(returning: Data(response.utf8))
                        } else {
                            continuation.resume(throwing: SyntheticAppleV11HermesHostError.unavailable)
                        }
                    }
                }
            }
            try Task.checkCancellation()
            return result
        } onCancel: {
            cancelled.withLock { $0 = true }
            worker.async { [self] in host.cancelCurrentOperation() }
        }
    }

    func close() { host.close() }
}
#endif

/// Projects the settings and daily facts used by the supported rollup from a completed semantic frame.
private nonisolated enum NativeSleepWindow {
    static let maximumRequestBytes = 262_144
    static let maximumResultBytes = 2_097_152
    private static let maximumRenderConfigurationBytes = 98_304
    static let maximumSemanticFrameBytes = 131_072
    static let maximumSemanticResultBytes = 3_145_728

    private enum Presentation {
        case app
        case retainedFixture
    }

    private static let profile = "apple_health_data_v11"
    static let sleepKey = "sleep_total_hours"
    static let sleepNames = [
        sleepKey: "Total Sleep",
        "sleep_awake_hours": "Awake During Sleep",
        "sleep_core_hours": "Core Sleep",
        "sleep_deep_hours": "Deep Sleep",
        "sleep_in_bed_hours": "Time in Bed",
        "sleep_rem_hours": "REM Sleep",
        "sleep_bedtime": "Bedtime",
        "sleep_wake": "Wake Time"
    ]

    private static let workouts: [String: (unit: String, rule: String)] = [
        "workout_count": ("count", "sum"),
        "workout_minutes": ("min", "sum"),
        "workout_calories": ("kcal", "sum"),
        "workout_distance_km": ("km", "sum"),
        "workout_distance_mi": ("mi", "sum"),
        "workouts": ("", "union"),
        "workout_avg_heart_rate": ("bpm", "weighted_average"),
        "workout_max_heart_rate": ("bpm", "maximum"),
        "workout_min_heart_rate": ("bpm", "minimum"),
        "workout_running_cadence": ("spm", "weighted_average"),
        "workout_running_stride_length": ("m", "weighted_average"),
        "workout_running_ground_contact": ("ms", "weighted_average"),
        "workout_running_vertical_oscillation": ("cm", "weighted_average"),
        "workout_cycling_cadence": ("rpm", "weighted_average"),
        "workout_avg_power": ("W", "weighted_average"),
        "workout_max_power": ("W", "maximum"),
    ]

    static func supportsOutput(_ key: String) -> Bool {
        sleepNames[key] != nil || workouts[key] != nil || AppleV11StandardRangePresentation.outputs[key] != nil
    }

    static func selectedRangeKeys(_ configuration: [String: Any]) -> Set<String>? {
        let activity = Dictionary(grouping: AppleV11StandardRangePresentation.outputs.keys) {
            AppleV11StandardRangePresentation.outputs[$0]?.selection ?? ""
        }
        guard let selections = configuration["selected_selection_ids"] as? [String],
              (1...(sleepNames.count + activity.count + 1)).contains(selections.count),
              Set(selections).count == selections.count else { return nil }
        var keys: Set<String> = []
        for selection in selections {
            if selection == "workouts" {
                keys.formUnion(workouts.keys)
            } else if let outputs = activity[selection] {
                keys.formUnion(outputs)
            } else {
                let key = outputKey(selection)
                guard sleepNames[key] != nil else { return nil }
                keys.insert(key)
            }
        }
        return keys
    }

    private static func isClock(_ key: String) -> Bool {
        key == "sleep_bedtime" || key == "sleep_wake"
    }

    private static func outputKey(_ selection: String) -> String {
        isClock(selection) ? selection : selection + "_hours"
    }

    private static let maximumEncodedArtifactBytes = 699_052
    private static let nativeNotes =
        "Sum the daily values in the period. Daily averages divide by days with data, not calendar days."
    private static let clockNotes =
        "Summarize the time-of-day values across days; keep dates separate from clock-time calculations."

    private enum RangeFormat: String, CaseIterable {
        // This is the incumbent Rust renderer's canonical artifact order.
        case csv, json, markdown
        case bases = "obsidian_bases"

        var exportFormat: ExportFormat {
            switch self {
            case .csv: .csv
            case .json: .json
            case .markdown: .markdown
            case .bases: .obsidianBases
            }
        }

        var mediaType: String {
            switch self {
            case .csv: "text/csv; charset=utf-8"
            case .json: "application/json"
            case .markdown, .bases: "text/markdown; charset=utf-8"
            }
        }
    }

    private struct Output {
        let formats: [RangeFormat]
        let organized: Bool

        init?(requested: [String], folders: [String: String]) {
            let supported = RangeFormat.allCases
            let selected = supported.filter { requested.contains($0.rawValue) }
            guard !selected.isEmpty, selected.count == requested.count else { return nil }
            let flat = Dictionary(uniqueKeysWithValues: supported.map { ($0.rawValue, "") })
            let named = Dictionary(uniqueKeysWithValues: supported.map { ($0.rawValue, $0.exportFormat.formatFolderName) })
            guard folders == flat || folders == named else { return nil }
            formats = selected
            organized = folders == named
        }

        func paths(base: String, rollupDirectory: String, period: String) -> [String] {
            formats.map { format in
                let folder = organized ? format.exportFormat.formatFolderName : ""
                let suffix = format == .bases && !organized ? "-bases" : ""
                let filename = period + suffix + "." + format.exportFormat.fileExtension
                return [base, rollupDirectory, folder, "Range", filename].filter { !$0.isEmpty }.joined(separator: "/")
            }
        }
    }

    struct Request {
        let json: String
        let requestID: String
        let sessionID: String
        let registryVersion: UInt32
        let registryDigest: String
        let calendar: String
        let paths: [String]
        let mediaTypes: [String]
        let usesAppRollupPresentation: Bool

        func admits(_ candidate: AppleV11PreviewArtifactPlan) -> Bool {
            candidate.schema == "healthmd.artifact_plan" && candidate.artifactPlanVersion == 2
                && candidate.profile == NativeSleepWindow.profile
                && candidate.requestId == requestID && candidate.sessionId == sessionID
                && candidate.items.map(\.relativePath) == paths
                && candidate.items.map(\.mediaType) == mediaTypes
                && candidate.items.allSatisfy { $0.writeMode == "overwrite" && $0.contentBase64.count <= NativeSleepWindow.maximumEncodedArtifactBytes }
        }
    }

    static func comparison(
        from plan: CoreArtifactPlan, configuration: Data, semanticResult: Data
    ) -> (String, ArraySlice<CoreArtifactPlanItem>)? {
        guard plan.schema == "healthmd.artifact_plan", plan.artifactPlanVersion == 2, plan.profile == .appleHealthDataV11,
              let request = request(configuration: configuration, semanticResult: semanticResult),
              request.requestID == plan.requestId, request.sessionID == plan.sessionId else { return nil }
        let artifacts = plan.items.suffix(request.paths.count)
        guard artifacts.map(\.relativePath) == request.paths, artifacts.map(\.mediaType) == request.mediaTypes,
              artifacts.allSatisfy({ $0.writeMode == .overwrite && $0.content.count <= 524_288
                  && $0.byteCount == UInt64($0.content.count) }) else { return nil }
        return (request.json, artifacts)
    }

    static func request(configuration: Data, semanticResult: Data) -> Request? {
        guard configuration.count <= maximumRenderConfigurationBytes, semanticResult.count <= maximumSemanticResultBytes,
              let config = object(configuration), let semantic = object(semanticResult),
              config["schema"] as? String == "healthmd.render_session_config",
              config["profile"] as? String == profile,
              let version = config["registry_version"] as? UInt32, let registry = config["registry_sha256"] as? String,
              AppleExportEnginePin.isSupportedWakeDateRegistry(version: version, sha256: registry),
              ["render_input_version", "artifact_plan_version", "canonical_model_version",
               "profile_revision", "render_profile_revision"].allSatisfy({ config[$0] as? Int == 2 }),
              let requestID = config["request_id"] as? String, let sessionID = config["session_id"] as? String,
              let calendar = config["calendar_time_zone"] as? String, admitsCalendar(calendar, registryVersion: version),
              admitsUnitSystem(config["unit_system"], registryVersion: version), config["write_mode"] as? String == "overwrite",
              let requestedFormats = config["formats"] as? [String],
              config["api"] is NSNull,
              let paths = config["paths"] as? [String: Any],
              let base = paths["base_directory"] as? String, admitsBaseDirectory(base, registryVersion: version),
              let rollupDirectory = paths["rollup_directory"] as? String, ["Rollups", "rollups"].contains(rollupDirectory),
              paths["bases_suffix"] as? String == "-bases",
              let folders = paths["format_folders"] as? [String: String],
              let output = Output(requested: requestedFormats, folders: folders),
              let rollups = config["rollups"] as? [String: Any],
              let generatedAt = rollups["generated_at"] as? String,
              let metrics = rollups["metrics"] as? [String: [String: Any]], !metrics.isEmpty,
              let first = metrics.first, let presentation = admittedPresentation(first.value, key: first.key),
              metrics.allSatisfy({ admittedPresentation($0.value, key: $0.key) == presentation })
        else { return nil }
        let cohort = Set(metrics.keys) != [sleepKey]
        let activity = metrics.keys.contains { AppleV11StandardRangePresentation.outputs[$0] != nil }
        let mixed = activity || metrics.keys.contains { workouts[$0] != nil }
        let precise = version == HealthMdWorkoutRangeRegistryContract.registryVersion
        guard !cohort || (precise && presentation == .app),
              let range = range(from: semantic, sessionID: sessionID, calendar: calendar, registry: registry,
                keys: Set(metrics.keys), cohort: cohort, mixed: mixed, allowSubhourPrecision: precise) else { return nil }

        let period = range.start + "_to_" + range.end
        let artifactPaths = output.paths(base: base, rollupDirectory: rollupDirectory, period: period)
        guard artifactPaths.allSatisfy(NativeExportArtifact.isValidRelativePath) else { return nil }

        // The range renderer's sleep metric always uses hours. Keep the private
        // callable's canonical unit setting for either admitted display preference.
        var request: [String: Any] = [
            "schema": "healthmd.apple_v11_sleep_range_combined_comparison", "interface_version": mixed ? 4 : cohort ? 3 : 2,
            "profile": profile, "registry_version": version, "registry_sha256": registry,
            "profile_revision": 2, "render_profile_revision": 2, "calendar_timezone": calendar, "timestamp_timezone": "UTC",
            "sleep_day_attribution": "morning_ends", "sleep_owner_day_rule": "session_end_date", "sleep_interval_clipping": "none",
            "unit_system": "metric", "base_directory": base, "rollup_directory": rollupDirectory,
            "format_directory": "", "write_mode": "overwrite", "request_id": requestID, "session_id": sessionID,
            "start_date": range.start, "end_date": range.end, "generated_at": generatedAt, "source_days": range.days,
        ]
        if mixed {
            request["presentation"] = activity ? "native_apple_range_rollup" : "native_sleep_workout_rollup"
            request["range_values"] = range.values
        } else if presentation == .app {
            request["presentation"] = cohort ? "native_sleep_durations" : "native_sleep_total"
        }
        if output.formats.count != RangeFormat.allCases.count || output.organized {
            request["output"] = ["formats": output.formats.map(\.rawValue), "organize_formats_into_folders": output.organized]
        }
        guard let bytes = try? JSONSerialization.data(withJSONObject: request, options: .withoutEscapingSlashes),
              bytes.count <= (mixed ? Self.maximumRequestBytes : cohort ? 16_384 : 4_096),
              let requestJSON = String(data: bytes, encoding: .utf8) else { return nil }
        return Request(json: requestJSON, requestID: requestID, sessionID: sessionID,
            registryVersion: version, registryDigest: registry, calendar: calendar, paths: artifactPaths,
            mediaTypes: output.formats.map(\.mediaType),
            usesAppRollupPresentation: presentation == .app && rollupDirectory == "Rollups")
    }

    static func admitsCalendar(_ calendar: String, registryVersion: UInt32) -> Bool {
        if calendar == "UTC" || calendar == "America/New_York" { return true }
        guard registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion, calendar.utf8.count <= 64,
              TimeZone(identifier: calendar) != nil else { return false }
        return calendar == "GMT" || calendar.range(
            of: "^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)+$", options: .regularExpression) != nil
    }

    private static func admitsUnitSystem(_ value: Any?, registryVersion: UInt32) -> Bool {
        let unit = value as? String
        return unit == "metric"
            || (unit == "imperial" && registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion)
    }

    private static func admitsBaseDirectory(_ value: String, registryVersion: UInt32) -> Bool {
        ["", "Health", "health"].contains(value)
            || (registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion
                && NativeExportArtifact.isValidRelativePath(value))
    }

    /// Check that the original capture contains no values eligible for this plan.
    static func isCapturedEmptyRange(configuration: Data, semanticResult: Data,
                                     semanticInput: (configuration: Data, frames: [Data]),
                                     requestID: String, sessionID: String, pin: AppleExportEnginePin) throws -> Bool {
        let (original, frames) = semanticInput
        guard (1...31).contains(frames.count), configuration.count <= maximumRenderConfigurationBytes, semanticResult.count <= maximumSemanticResultBytes,
              pin.hasExplicitWakeDateContracts, pin.registryVersion == HealthMdWorkoutRangeRegistryContract.registryVersion,
              let config = object(configuration),
              config["schema"] as? String == "healthmd.render_session_config",
              config["profile"] as? String == profile, config["request_id"] as? String == requestID,
              config["session_id"] as? String == sessionID,
              ["render_input_version", "artifact_plan_version", "canonical_model_version",
               "profile_revision", "render_profile_revision"].allSatisfy({ config[$0] as? Int == 2 }),
              config["registry_version"] as? UInt32 == pin.registryVersion,
              config["registry_sha256"] as? String == pin.registrySHA256,
              config["calendar_time_zone"] as? String == pin.calendarTimeZoneIdentifier,
              admitsUnitSystem(config["unit_system"], registryVersion: pin.registryVersion),
              config["write_mode"] as? String == "overwrite",
              let paths = config["paths"] as? [String: Any], let base = paths["base_directory"] as? String,
              admitsBaseDirectory(base, registryVersion: pin.registryVersion),
              config["rollups"] is NSNull, config["api"] is NSNull,
              let semantic = object(semanticResult),
              semantic["schema"] as? String == "healthmd.semantic_result",
              semantic["profile"] as? String == profile, semantic["state"] as? String == "completed",
              semantic["session_id"] as? String == sessionID,
              semantic["registry_sha256"] as? String == pin.registrySHA256,
              ["semantic_input_version", "canonical_model_version", "profile_revision"].allSatisfy({ semantic[$0] as? Int == 2 }),
              semantic["records_accepted"] as? Int == 0,
              semantic["next_batch_index"] as? Int == frames.count,
              (semantic["rollups"] as? [Any])?.isEmpty == true,
              (semantic["retained_extensions"] as? [Any])?.isEmpty == true,
              let days = semantic["days"] as? [[String: Any]], days.count == frames.count,
              original.count <= 8_192, let selection = object(original),
              selection["schema"] as? String == "healthmd.semantic_session_config",
              selection["session_id"] as? String == sessionID,
              selection["profile"] as? String == profile,
              selection["registry_sha256"] as? String == pin.registrySHA256,
              let selectedKeys = selectedRangeKeys(selection),
              let disabled = selection["disabled_output_keys"] as? [String] else { return false }
        let expectedKeys = selectedKeys.subtracting(disabled).sorted()
        let selected = Set(selection["selected_selection_ids"] as? [String] ?? [])
        let pressureSelected = bloodPressureSelections.isSubset(of: selected)
        guard semantic["selected_output_keys"] as? [String] == expectedKeys else { return false }

        var previous: String?
        var filtered = 0
        for (index, day) in days.enumerated() {
            try Task.checkCancellation()
            guard let owner = civilDate(day["owner_date"]), previous.map({ $0 < owner }) ?? true,
                  (day["values"] as? [Any])?.isEmpty == true,
                  frames[index].count <= maximumSemanticFrameBytes, let frame = object(frames[index]),
                  frame["schema"] as? String == "healthmd.semantic_input",
                  frame["semantic_input_version"] as? Int == 2,
                  frame["session_id"] as? String == sessionID,
                  frame["batch_index"] as? Int == index,
                  frame["final_batch"] as? Bool == (index == frames.count - 1),
                  frame["owner_dates"] as? [String] == [owner],
                  let records = frame["records"] as? [[String: Any]], records.count <= sleepNames.count + workouts.count + AppleV11StandardRangePresentation.outputs.count else { return false }
            var seen: Set<String> = []
            for record in records {
                guard let key = record["output_key"] as? String, supportsOutput(key),
                      seen.insert(key).inserted, record["owner_date"] as? String == owner,
                      let selection = record["semantic_id"] as? String,
                      matchesSelection(selection, key: key),
                      let attributed = record["selection_ids"] as? [String] else { return false }
                if bloodPressureSelections.contains(selection) {
                    guard attributed.count == bloodPressureSelections.count, Set(attributed) == bloodPressureSelections,
                          !expectedKeys.contains(key) || !pressureSelected else { return false }
                } else {
                    guard attributed == [selection], !expectedKeys.contains(key) else { return false }
                }
                filtered += 1
            }
            previous = owner
        }
        return semantic["records_filtered"] as? Int == filtered
    }

    private static let bloodPressureSelections: Set<String> = ["blood_pressure_systolic", "blood_pressure_diastolic"]

    private static func matchesSelection(_ selection: String, key: String) -> Bool {
        if let activity = AppleV11StandardRangePresentation.outputs[key] { return activity.selection == selection }
        return workouts[key] != nil ? selection == "workouts" : outputKey(selection) == key
    }

    private static func admittedWorkoutPresentation(_ presentation: [String: Any], key: String,
                                                      unit: String, rule: String) -> Presentation? {
        let label = key.split(separator: "_").map { $0.capitalized }.joined(separator: " ")
        guard presentation["display_name"] as? String == label,
              presentation["category"] as? String == "Workouts",
              presentation["unit"] as? String == unit else { return nil }
        let order = switch rule {
        case "union": ["union", "value_counts", "days_counted"]
        case "weighted_average": ["weighted_average", "minimum_daily_value", "maximum_daily_value", "latest", "days_counted"]
        default: ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"]
        }
        let notes = switch rule {
        case "weighted_average": "Weighted by active seconds of workouts with this measurement; missing measurements do not contribute."
        case "maximum": "Maximum available workout measurement in the requested range."
        case "minimum": "Minimum available workout measurement in the requested range."
        case "sum": "Sum of available daily workout values in the requested range."
        default: "Distinct recorded workout types in the requested range."
        }
        guard presentation["statistic_order"] as? [String] == order,
              presentation["notes"] as? String == notes else { return nil }
        return .app
    }

    private static func admittedPresentation(_ presentation: [String: Any], key: String) -> Presentation? {
        guard presentation["key"] as? String == key, presentation["canonical_key"] as? String == key else { return nil }
        if let activity = AppleV11StandardRangePresentation.outputs[key] {
            guard presentation["display_name"] as? String == activity.label,
                  presentation["category"] as? String == activity.category,
                  presentation["unit"] as? String == activity.unit,
                  presentation["statistic_order"] as? [String] == activity.statistics,
                  activity.notes.map({ $0 == presentation["notes"] as? String }) ?? (presentation["notes"] is NSNull)
            else { return nil }
            return .app
        }
        if let workout = workouts[key] {
            return admittedWorkoutPresentation(presentation, key: key, unit: workout.unit, rule: workout.rule)
        }
        let clock = isClock(key)
        guard let name = sleepNames[key], presentation["display_name"] as? String == name,
              presentation["category"] as? String == "Sleep",
              presentation["unit"] as? String == (clock ? "time" : "hours") else { return nil }
        let order = presentation["statistic_order"] as? [String]
        let expectedOrder = clock ? ["earliest_time", "latest_time", "average_time_of_day", "days_counted"]
            : ["sum", "daily_average", "minimum_daily_value", "maximum_daily_value", "days_counted"]
        if order == expectedOrder, presentation["notes"] as? String == (clock ? clockNotes : nativeNotes) { return .app }
        if key == sleepKey, order == ["daily_average", "minimum", "maximum"], presentation["notes"] is NSNull { return .retainedFixture }
        return nil
    }

    private static func range(
        from semantic: [String: Any], sessionID: String, calendar: String, registry: String,
        keys: Set<String>, cohort: Bool, mixed: Bool, allowSubhourPrecision: Bool
    ) -> (start: String, end: String, days: [[String: Any]], values: [[String: Any]])? {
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
              let values = rollup["values"] as? [[String: Any]], values.count == keys.count,
              let days = semantic["days"] as? [[String: Any]], days.count == sources.count else { return nil }

        var expectedCounts: [String: Int] = [:]
        for value in values {
            guard let key = value["output_key"] as? String, keys.contains(key),
                  expectedCounts[key] == nil, value["rule"] as? String == (AppleV11StandardRangePresentation.outputs[key]?.rule
                      ?? workouts[key]?.rule ?? (isClock(key) ? "time_of_day" : "sum")),
                  let count = value["days_counted"] as? Int, (1...sources.count).contains(count) else { return nil }
            expectedCounts[key] = count
        }
        var actualCounts: [String: Int] = [:]
        var projected: [[String: Any]] = []
        for (day, source) in zip(days, sources) {
            guard civilDate(day["owner_date"]) == source, start <= source, source <= end,
                  let metrics = day["values"] as? [[String: Any]], metrics.count <= keys.count else { return nil }
            if mixed {
                let dayKeys = Set(metrics.compactMap { $0["output_key"] as? String })
                guard dayKeys.count == metrics.count, dayKeys.isSubset(of: keys) else { return nil }
                for key in dayKeys { actualCounts[key, default: 0] += 1 }
                projected.append(["owner_date": source])
                continue
            }
            var durations: [String: String] = [:]
            var clocks: [String: String] = [:]
            for metric in metrics {
                guard let key = metric["output_key"] as? String, keys.contains(key), durations[key] == nil, clocks[key] == nil,
                      let value = metric["value"] as? [String: Any], value["value_type"] as? String == "number",
                      let unit = value["unit"] as? [String: String], unit["id"] == (isClock(key) ? "time_of_day_minute" : "hour"),
                      let number = value["number"] as? [String: String], number["representation"] == "binary64",
                      let hex = number["bits"], hex.utf8.count == 16, let binary = UInt64(hex, radix: 16),
                      hex == String(format: "%016llx", binary) else { return nil }
                let amount = Double(bitPattern: binary)
                if isClock(key) {
                    guard amount >= 0, amount < 1440, amount.rounded() == amount, amount.sign == .plus else { return nil }
                    clocks[key] = hex
                } else {
                    guard amount >= 1 / 3_600_000_000_000.0, amount <= 48,
                          allowSubhourPrecision || (amount * 4).rounded() == amount * 4 else { return nil }
                    durations[key] = hex
                }
                actualCounts[key, default: 0] += 1
            }
            if cohort {
                var day: [String: Any] = ["owner_date": source, "sleep_hours_bits": durations]
                if !clocks.isEmpty { day["sleep_minutes_bits"] = clocks }
                projected.append(day)
            } else {
                projected.append(["owner_date": source, "sleep_total_hours_bits": durations[sleepKey] as Any? ?? NSNull()])
            }
        }
        guard actualCounts == expectedCounts else { return nil }
        return (start, end, projected, values)
    }

    static func object(_ data: Data) -> [String: Any]? {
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
