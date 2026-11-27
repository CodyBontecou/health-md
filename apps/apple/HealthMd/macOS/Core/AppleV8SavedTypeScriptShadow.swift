#if os(macOS)
import Foundation
import HealthMdCoreRust
import HealthMdJavaScriptHost
import OSLog
import os

/// Bounded comparison programs for retained, native-selected Apple v8 exports.
nonisolated enum AppleV8SavedTypeScriptShadow {
    static var isEnabled: Bool {
#if DEBUG && HEALTHMD_APPLE_V8_TYPESCRIPT_SHADOW
        true
#else
        false
#endif
    }

    private static let log = Logger(subsystem: "com.healthmd", category: "AppleV8TypeScriptShadow")
    private static let utcStepsRevision = "6cfa43aed03ee4fea7af55e17680e5ae6b43e27b"
    private static let nativeCsvRevision = "97edd116e3ceb68492dd6f19111b948668970cc7"
    private static let nativeCsvDate = "2026-03-15"
    private static let kathmanduBasesRevision = "c2745e940ea23baa16dcf58d816f75fc26644cfe"
    private static let kathmanduBasesDate = "2026-07-25"

    enum Program: String, Sendable {
        case utcAllFour = "healthmd.private_apple_v8_saved_all_four_overwrite"
        case nativeUtcCsv = "healthmd.private_apple_v8_native_csv_overwrite"
        case kathmanduBases = "healthmd.private_apple_v8_saved_bases_overwrite"

        func accepts(_ artifacts: [NativeExportArtifact]) -> Bool {
            guard artifacts.allSatisfy({ $0.role == .file && $0.writeMode == .overwrite }) else { return false }
            switch self {
            case .utcAllFour:
                return artifacts.count == 4
            case .nativeUtcCsv:
                guard artifacts.count == 1, let artifact = artifacts.first else { return false }
                return artifact.relativePath == "Health/2026-03-15.csv"
                    && artifact.mediaType == "text/csv; charset=utf-8"
            case .kathmanduBases:
                guard artifacts.count == 1, let artifact = artifacts.first else { return false }
                return artifact.relativePath == "Health/Bases/2026-07-25.md"
                    && artifact.byteCount == 466
                    && artifact.sha256 == "67bbe7a0f3515ad0d6ba28e9efea6b2157240a7c259c751fad3e1faaf734c835"
            }
        }
    }

    static func program(
        surface: AppleExportOperationSurface,
        savedPin: AppleExportEnginePin?,
        ownerDates: [String],
        hasRange: Bool,
        formats: Set<ExportFormat>,
        isFrozenOverwrite: Bool
    ) -> Program? {
        guard surface == .localVaultWithoutSideEffects, let savedPin,
              savedPin.engine == .shadow, savedPin.profile == AppleExportEnginePin.profileID,
              ownerDates.count == 1, !hasRange else { return nil }
        if savedPin.coreSourceRevision == utcStepsRevision && savedPin.calendarTimeZoneIdentifier == "UTC" {
            return .utcAllFour
        }
        if savedPin.coreSourceRevision == nativeCsvRevision
            && savedPin.calendarTimeZoneIdentifier == "UTC"
            && ownerDates == [nativeCsvDate] && formats == [.csv] && isFrozenOverwrite {
            return .nativeUtcCsv
        }
        if savedPin.coreSourceRevision == kathmanduBasesRevision
            && savedPin.calendarTimeZoneIdentifier == "Asia/Kathmandu"
            && ownerDates == [kathmanduBasesDate] && formats == [.obsidianBases] && isFrozenOverwrite {
            return .kathmanduBases
        }
        return nil
    }

    struct Request: Encodable, Sendable {
        let schema: String
        let version = 1
        let request_id: String
        let session_id: String
        let pin: AppleExportEnginePin
        let semantic_configuration: String
        let semantic_batch: String
        let semantic_result: String
        let render_configuration: String
        let render_batch: String

        init?(
            program: Program,
            identity: AppleExportOperationIdentity,
            pin: AppleExportEnginePin,
            semanticConfiguration: Data,
            semanticBatches: [Data],
            semanticResult: Data,
            renderConfiguration: Data,
            renderBatches: [Data]
        ) {
            func frame(_ bytes: Data) -> String? {
                guard bytes.count <= 4_096,
                      let text = String(data: bytes, encoding: .utf8),
                      text.utf8.elementsEqual(bytes) else { return nil }
                return text
            }
            guard semanticBatches.count == 1, renderBatches.count == 1,
                  let semanticConfiguration = frame(semanticConfiguration),
                  let semanticBatch = frame(semanticBatches[0]),
                  let semanticResult = frame(semanticResult),
                  let renderConfiguration = frame(renderConfiguration),
                  let renderBatch = frame(renderBatches[0]) else { return nil }
            schema = program.rawValue
            request_id = identity.requestID
            session_id = identity.sessionID
            self.pin = pin
            semantic_configuration = semanticConfiguration
            semantic_batch = semanticBatch
            semantic_result = semanticResult
            render_configuration = renderConfiguration
            render_batch = renderBatch
        }
    }

    enum Outcome: String, Sendable {
        case matched
        case mismatched
        case unavailable
    }

    static func observe(_ request: Request, incumbent: NativeExportArtifactPlan) async {
        guard !Task.isCancelled, let program = Program(rawValue: request.schema),
              program.accepts(incumbent.artifacts) else { return }
        let cancellation = OSAllocatedUnfairLock(initialState: false)
        let worker = Task.detached(priority: .utility) {
            compare(request, program: program, incumbent: incumbent,
                    checkingCancellation: { cancellation.withLock { $0 } })
        }
        let outcome = await withTaskCancellationHandler {
            await worker.value
        } onCancel: {
            cancellation.withLock { $0 = true }
            worker.cancel()
        }
        guard !Task.isCancelled else { return }
        log.debug("Saved Apple v8 TypeScript comparison: \(outcome.rawValue, privacy: .public)")
    }

    private static func compare(
        _ request: Request,
        program: Program,
        incumbent: NativeExportArtifactPlan,
        checkingCancellation: @Sendable () -> Bool
    ) -> Outcome {
        do {
            try Task.checkCancellation()
            let bytes = try JSONEncoder().encode(request)
            guard bytes.count <= 8_192,
                  let json = String(data: bytes, encoding: .utf8) else { return .unavailable }
            guard !checkingCancellation() else { return .unavailable }
            let result: Data
            switch program {
            case .utcAllFour:
                let host = try HealthMdAppleV8SavedAllFourUTCDateOverwriteShadowHost()
                defer { host.close() }
                result = try host.plan(requestJSON: json, checkingCancellation: checkingCancellation)
            case .nativeUtcCsv:
                let host = try HealthMdAppleV8NativeCsvOverwriteShadowHost()
                defer { host.close() }
                result = try host.plan(requestJSON: json, checkingCancellation: checkingCancellation)
            case .kathmanduBases:
                let host = try HealthMdAppleV8SavedBasesOverwriteShadowHost()
                defer { host.close() }
                result = try host.plan(requestJSON: json)
            }
            try Task.checkCancellation()
            guard !checkingCancellation() else { return .unavailable }
            return try JSONDecoder().decode(ComparedPlan.self, from: result).matches(incumbent)
                ? .matched : .mismatched
        } catch {
            return .unavailable
        }
    }

    fileprivate struct ComparedPlan: Decodable {
        struct Item: Decodable {
            let artifact_id: String
            let relative_path: String
            let media_type: String
            let write_mode: String
            let content_base64: String
            let byte_count: UInt64
            let sha256: String
        }

        let schema: String
        let artifact_plan_version: UInt32
        let request_id: String
        let session_id: String
        let profile: String
        let items: [Item]
        let total_byte_count: UInt64

        func matches(
            _ plan: NativeExportArtifactPlan,
            profileID: String = AppleExportEnginePin.profileID,
            coreProfile: CoreMetricRegistryProfile = .appleHealthDataV8
        ) -> Bool {
            guard schema == NativeExportArtifactPlan.schema,
                  artifact_plan_version == plan.artifactPlanVersion,
                  request_id.utf8.elementsEqual(plan.requestID.utf8),
                  session_id.utf8.elementsEqual(plan.sessionID.utf8),
                  profile == profileID,
                  plan.profile == coreProfile,
                  total_byte_count == plan.totalByteCount,
                  items.count == plan.artifacts.count else { return false }
            return zip(items, plan.artifacts).allSatisfy { item, artifact in
                guard case .inline(let nativeBytes) = artifact.content else { return false }
                return item.artifact_id == artifact.id
                    && item.relative_path.utf8.elementsEqual(artifact.relativePath.utf8)
                    && item.media_type == artifact.mediaType
                    && item.write_mode == "overwrite"
                    && item.byte_count == artifact.byteCount
                    && item.sha256 == artifact.sha256
                    && Data(base64Encoded: item.content_base64) == nativeBytes
            }
        }
    }
}

#if DEBUG
/// One synthetic Vault export can compare the exact retained Steps fixture after native publication.
nonisolated enum AppleV8SyntheticVaultComparison {
    @TaskLocal private static var scope: Scope?
    @TaskLocal private static var pending: Publication?

    static var isCapturing: Bool { pending != nil }

    static func withScope(
        at root: URL,
        observe: @escaping @Sendable (AppleV8SavedTypeScriptShadow.Outcome) -> Void,
        isolation: isolated (any Actor)? = #isolation,
        operation: () async throws -> DailyExportWriteResult
    ) async rethrows -> DailyExportWriteResult {
        let admitted = scope == nil ? Scope(root: root, observe: observe) : nil
        return try await $scope.withValue(admitted, operation: operation)
    }

    static func claim(at root: URL) -> Publication? {
        guard let scope, scope.root == root, !Task.isCancelled else { return nil }
        return scope.unused.withLock { unused in
            guard unused else { return nil }
            unused = false
            return Publication(observe: scope.observe)
        }
    }

    static func capture(
        for publication: Publication?,
        isolation: isolated (any Actor)? = #isolation,
        plan: () async throws -> AppleLooseDailyPlanResolution
    ) async rethrows -> AppleLooseDailyPlanResolution {
        try await $pending.withValue(publication, operation: plan)
    }

    static func offer(
        surface: AppleExportOperationSurface,
        configuration: Data,
        batches: [Data],
        incumbent: NativeExportArtifactPlan
    ) {
        guard let pending, surface == .localVaultWithoutSideEffects,
              incumbent.profile == .appleHealthDataV8, incumbent.requestID == "m6-request",
              incumbent.sessionID == "m6-session", incumbent.artifacts.count == 1,
              let artifact = incumbent.artifacts.first, artifact.role == .file,
              artifact.writeMode == .overwrite, artifact.relativePath == "Health/2026-03-15.json",
              artifact.mediaType == "application/json", artifact.byteCount == 358,
              artifact.sha256 == "6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d",
              batches.count == 1, let batch = batches.first,
              NativeExportArtifact.sha256(of: configuration) == "d5bb77d468b1654b822039d0343baa4914ada8874e9f1e61eb175be450f47319",
              NativeExportArtifact.sha256(of: batch) == "7f92577d64da21af8084dc569d4b0d208f9ac5e8fd391fd9f4474dc4bb8baff8"
        else { return }
        pending.offer(.init(configuration: configuration, batch: batch, incumbent: incumbent))
    }

    private final class Scope: Sendable {
        let root: URL
        let observe: @Sendable (AppleV8SavedTypeScriptShadow.Outcome) -> Void
        let unused = OSAllocatedUnfairLock(initialState: true)

        init(root: URL, observe: @escaping @Sendable (AppleV8SavedTypeScriptShadow.Outcome) -> Void) {
            self.root = root
            self.observe = observe
        }
    }

    fileprivate struct Witness: Sendable {
        let configuration: Data
        let batch: Data
        let incumbent: NativeExportArtifactPlan
    }

    final class Publication: Sendable {
        private enum State: Sendable {
            case awaitingPlan
            case offered(Witness)
            case closed
        }

        private let state = OSAllocatedUnfairLock(initialState: State.awaitingPlan)
        private let observe: @Sendable (AppleV8SavedTypeScriptShadow.Outcome) -> Void

        fileprivate init(observe: @escaping @Sendable (AppleV8SavedTypeScriptShadow.Outcome) -> Void) {
            self.observe = observe
        }

        fileprivate func offer(_ witness: Witness) {
            state.withLock { state in
                if case .awaitingPlan = state {
                    state = .offered(witness)
                } else {
                    state = .closed
                }
            }
        }

        func comparePublished(_ incumbent: NativeExportArtifactPlan) async {
            let witness = state.withLock { state -> Witness? in
                defer { state = .closed }
                guard case let .offered(witness) = state, witness.incumbent == incumbent else { return nil }
                return witness
            }
            guard let witness, !Task.isCancelled else { return }
            let outcome = await Task.detached(priority: .utility) { Self.compare(witness) }.value
            if !Task.isCancelled { observe(outcome) }
        }

        private static func compare(_ witness: Witness) -> AppleV8SavedTypeScriptShadow.Outcome {
            do {
                let request = try JSONEncoder().encode([
                    "config": String(decoding: witness.configuration, as: UTF8.self),
                    "batch": String(decoding: witness.batch, as: UTF8.self),
                    "requestId": witness.incumbent.requestID,
                    "folder": "Health",
                ])
                let host = try HealthMdAppleV8StepsJSONShadowHost()
                defer { host.close() }
                let result = try host.plan(requestJSON: String(decoding: request, as: UTF8.self))
                let exact = try JSONDecoder().decode(AppleV8SavedTypeScriptShadow.ComparedPlan.self, from: result)
                return exact.matches(witness.incumbent) ? .matched : .mismatched
            } catch {
                return .unavailable
            }
        }
    }
}
#endif

#if DEBUG && HEALTHMD_APPLE_V7_TYPESCRIPT_SHADOW
/// Compare the archived saved v7 UTC Steps singleton while native selection remains authoritative.
nonisolated enum AppleV7SavedTypeScriptShadow {
    private static let log = Logger(subsystem: "com.healthmd", category: "AppleV7TypeScriptShadow")
    private static let profile = "apple_health_data_v7"
    private static let savedRevision = "c77024b87170260531f8df8fc5b604ad35375466"
    private static let ownerDate = "2026-03-15"

    /// The package's version-2 ingress binds the already chosen native operation IDs.
    struct Request: Encodable, Sendable {
        let schema = "healthmd.private_apple_v7_maintained_steps_json"
        let version = 2
        let request_id: String
        let session_id: String
        let semantic_result: String
        let render_configuration: String
        let render_batch: String

        init?(
            surface: AppleExportOperationSurface, savedPin: AppleExportEnginePin?, ownerDates: [String],
            hasRollups: Bool, formats: Set<ExportFormat>, isFrozenOverwrite: Bool,
            identity: AppleExportOperationIdentity, semanticBatchCount: Int, semanticResult: Data,
            renderConfiguration: Data, renderBatches: [Data]
        ) {
            // The planner has already validated every compatibility field of this pin
            // with the incumbent core and registry. Keep this observation on the archived pin.
            guard surface == .localVaultWithoutSideEffects, let savedPin,
                  savedPin.engine == .shadow, savedPin.profile == AppleV7SavedTypeScriptShadow.profile,
                  savedPin.registrySHA256 == AppleExportEnginePin.historicalRegistrySHA256,
                  savedPin.coreSourceRevision == AppleV7SavedTypeScriptShadow.savedRevision,
                  savedPin.calendarTimeZoneIdentifier == "UTC", identity.calendarTimeZoneIdentifier == "UTC",
                  ownerDates == [AppleV7SavedTypeScriptShadow.ownerDate], !hasRollups,
                  formats == [.json], isFrozenOverwrite, semanticBatchCount == 1, renderBatches.count == 1 else { return nil }

            func frame(_ bytes: Data) -> String? {
                guard bytes.count <= 2_048, let text = String(data: bytes, encoding: .utf8),
                      text.utf8.elementsEqual(bytes) else { return nil }
                return text
            }
            guard let semanticResult = frame(semanticResult), let renderConfiguration = frame(renderConfiguration),
                  let renderBatch = frame(renderBatches[0]) else { return nil }
            request_id = identity.requestID
            session_id = identity.sessionID
            semantic_result = semanticResult
            render_configuration = renderConfiguration
            render_batch = renderBatch
        }
    }

    static func observe(_ request: Request, native: NativeExportArtifactPlan, rust: NativeExportArtifactPlan) async {
        guard !Task.isCancelled, native == rust, native.profile == .appleHealthDataV7,
              request.request_id.utf8.elementsEqual(native.requestID.utf8),
              request.session_id.utf8.elementsEqual(native.sessionID.utf8),
              native.artifacts.count == 1, let artifact = native.artifacts.first, let rustArtifact = rust.artifacts.first,
              artifact.role == .file, artifact.writeMode == .overwrite,
              artifact.relativePath == "Health/\(ownerDate).json", artifact.mediaType == "application/json",
              artifact.byteCount == 358,
              artifact.sha256 == "d2267cc937b08f197c8775698710a620b58f9c27843c6a15eac1ce70af7c5260",
              case .inline(let bytes) = artifact.content, case .inline(let rustBytes) = rustArtifact.content,
              bytes == rustBytes else { return }

        let cancellation = OSAllocatedUnfairLock(initialState: false)
        let worker = Task.detached(priority: .utility) {
            try? compare(request, native: native, checkingCancellation: { cancellation.withLock { $0 } })
        }
        let result = await withTaskCancellationHandler {
            await worker.value
        } onCancel: {
            cancellation.withLock { $0 = true }
            worker.cancel()
        }
        guard !Task.isCancelled else { return }
        let outcome = result.map { $0 ? "matched" : "mismatched" } ?? "unavailable"
        log.debug("Saved Apple v7 TypeScript comparison: \(outcome, privacy: .public)")
    }

    private static func compare(
        _ request: Request,
        native: NativeExportArtifactPlan,
        checkingCancellation: @Sendable () -> Bool
    ) throws -> Bool? {
        try Task.checkCancellation()
        let bytes = try JSONEncoder().encode(request)
        guard bytes.count <= HealthMdAppleV7MaintainedStepsJSONShadowHost.maximumRequestBytes,
              let json = String(data: bytes, encoding: .utf8) else { return nil }
        try Task.checkCancellation()
        let host = try HealthMdAppleV7MaintainedStepsJSONShadowHost()
        defer { host.close() }
        let result = try host.plan(requestJSON: json, checkingCancellation: checkingCancellation)
        try Task.checkCancellation()
        return try JSONDecoder().decode(AppleV8SavedTypeScriptShadow.ComparedPlan.self, from: result)
            .matches(native, profileID: profile, coreProfile: .appleHealthDataV7)
    }
}
#endif
#endif
