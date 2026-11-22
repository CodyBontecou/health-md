#if os(macOS)
import Foundation
import HealthMdCoreRust
import HealthMdJavaScriptHost
import OSLog
import os

/// The packaged program currently accepts the saved v8 UTC Steps overwrite contract.
nonisolated enum AppleV8SavedTypeScriptShadow {
    static var isEnabled: Bool {
#if DEBUG && HEALTHMD_APPLE_V8_TYPESCRIPT_SHADOW
        true
#else
        false
#endif
    }

    private static let log = Logger(subsystem: "com.healthmd", category: "AppleV8TypeScriptShadow")
    private static let savedCoreRevision = "6cfa43aed03ee4fea7af55e17680e5ae6b43e27b"

    static func admits(
        surface: AppleExportOperationSurface,
        savedPin: AppleExportEnginePin?,
        ownerCount: Int,
        hasRange: Bool
    ) -> Bool {
        guard let savedPin else { return false }
        return surface == .localVaultWithoutSideEffects
            && savedPin.engine == .shadow && savedPin.profile == AppleExportEnginePin.profileID
            && savedPin.coreSourceRevision == savedCoreRevision && savedPin.calendarTimeZoneIdentifier == "UTC"
            && ownerCount == 1 && !hasRange
    }

    struct Request: Encodable, Sendable {
        let schema = "healthmd.private_apple_v8_saved_all_four_overwrite"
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
        guard !Task.isCancelled,
              incumbent.artifacts.count == 4,
              incumbent.artifacts.allSatisfy({ $0.role == .file && $0.writeMode == .overwrite }) else { return }
        let cancellation = OSAllocatedUnfairLock(initialState: false)
        let worker = Task.detached(priority: .utility) {
            compare(request, incumbent: incumbent, checkingCancellation: { cancellation.withLock { $0 } })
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
        incumbent: NativeExportArtifactPlan,
        checkingCancellation: @Sendable () -> Bool
    ) -> Outcome {
        do {
            try Task.checkCancellation()
            let bytes = try JSONEncoder().encode(request)
            guard bytes.count <= 8_192,
                  let json = String(data: bytes, encoding: .utf8) else { return .unavailable }
            let host = try HealthMdAppleV8SavedAllFourUTCDateOverwriteShadowHost()
            defer { host.close() }
            let result = try host.plan(requestJSON: json, checkingCancellation: checkingCancellation)
            try Task.checkCancellation()
            return try JSONDecoder().decode(ComparedPlan.self, from: result).matches(incumbent)
                ? .matched : .mismatched
        } catch {
            return .unavailable
        }
    }

    private struct ComparedPlan: Decodable {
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

        func matches(_ plan: NativeExportArtifactPlan) -> Bool {
            guard schema == NativeExportArtifactPlan.schema,
                  artifact_plan_version == plan.artifactPlanVersion,
                  request_id.utf8.elementsEqual(plan.requestID.utf8),
                  session_id.utf8.elementsEqual(plan.sessionID.utf8),
                  profile == AppleExportEnginePin.profileID,
                  plan.profile == .appleHealthDataV8,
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
#endif
