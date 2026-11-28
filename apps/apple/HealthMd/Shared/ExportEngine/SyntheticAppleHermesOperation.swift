#if DEBUG && os(iOS) && targetEnvironment(simulator) && (HEALTHMD_SYNTHETIC_APPLE_V11_RANGE_PREVIEW || HEALTHMD_SYNTHETIC_APPLE_DESTINATION_TEXT || HEALTHMD_SYNTHETIC_APPLE_FILE_BACKED_APPEND || HEALTHMD_SYNTHETIC_APPLE_DRIVE_COMPARISON || HEALTHMD_SYNTHETIC_APPLE_SCOPED_NOTE_COMPARISON)
import Foundation
import os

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

    func execute(_ request: String, read: (@Sendable (Bool, UInt64, Int) -> Data?)? = nil) async throws -> Data {
        try await withTaskCancellationHandler {
            let result: Data = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, any Error>) in
                worker.async { [self] in
                    guard !cancelled.withLock({ $0 }) else {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    let complete: HMDRegistryHostCompletion = { response, error in
                        if let error {
                            continuation.resume(throwing: error)
                        } else if let response {
                            continuation.resume(returning: Data(response.utf8))
                        } else {
                            continuation.resume(throwing: SyntheticAppleV11HermesHostError.unavailable)
                        }
                    }
                    if let read {
                        host.executeFileAppend(request, read: { destination, offset, length in
                            guard let count = Int(exactly: length) else { return nil }
                            return read(destination, offset, count)
                        }, completion: complete)
                    } else {
                        host.executeRequest(request, completion: complete)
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
