import CryptoKit
import Foundation
import JavaScriptCore

/// Compares bytes after native Drive destination admission.
public enum HealthMdAppleDriveFinalBytesHost {
    public enum Intent: String, Sendable {
        case overwrite, append
        case markdownUpdate = "markdown_update"
        case dailyNoteMerge = "daily_note_merge"
    }

    public enum RecordProfile: String, Sendable {
        case v8 = "apple-v8"
        case v11 = "apple-v11"
    }

    public struct ScopedPolicy {
        let profile: RecordProfile
        let merge: (String) throws -> String

        public init(profile: RecordProfile, merge: @escaping (String) throws -> String) {
            self.profile = profile
            self.merge = merge
        }
    }

    public enum Decision: Equatable, Sendable {
        case merged(Data)
        case remoteConflict
    }

    public enum Failure: Error, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidDecision
    }

    private static let bundleBytes = 58_418
    private static let bundleSHA256 = "e1d1bd6e2cf38233c7ac9c30ea07130be15c7591e7b8a14cfb9ea53e4bac9331"

    public static func plan(
        intent: Intent, baseline: Data?, fragment: Data, scopedPolicy: ScopedPolicy? = nil
    ) throws -> Decision {
        guard let url = Bundle.module.url(forResource: "apple-drive-final-bytes-swift-host", withExtension: "js"),
              let file = try? FileHandle(forReadingFrom: url) else {
            throw Failure.bundleUnavailable
        }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: bundleBytes + 1), bytes.count == bundleBytes,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == bundleSHA256,
              let script = String(data: bytes, encoding: .utf8), let context = JSContext() else {
            throw Failure.initializationFailed
        }
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(script)
        guard context.exception == nil,
              let driver = context.objectForKeyedSubscript("HealthMdAppleDriveFinalBytesSwiftHost"),
              driver.isObject else {
            throw Failure.initializationFailed
        }

        var callbackInvocations = 0
        var callbackError: Error?
        let callback: @convention(block) (String) -> String? = { existing in
            callbackInvocations += 1
            guard callbackInvocations == 1, intent == .dailyNoteMerge, let scopedPolicy,
                  let nativeExisting = String(data: baseline ?? Data(), encoding: .utf8),
                  nativeExisting.utf8.elementsEqual(existing.utf8) else {
                callbackError = Failure.invalidDecision
                return nil
            }
            do {
                return try scopedPolicy.merge(nativeExisting)
            } catch {
                callbackError = error
                return nil
            }
        }
        let prior: Any = baseline.map(encodeBytes) as Any? ?? NSNull()
        let profile: Any = scopedPolicy.map { $0.profile.rawValue } as Any? ?? NSNull()
        let result = driver.call(withArguments: [
            intent.rawValue, prior, encodeBytes(fragment), profile, callback as AnyObject,
        ])
        if let callbackError { throw callbackError }
        guard context.exception == nil, let result,
              let outcome = result.objectForKeyedSubscript("outcome"), outcome.isString,
              let output = result.objectForKeyedSubscript("bytes") else {
            throw Failure.invalidDecision
        }
        switch outcome.toString() {
        case "merged":
            guard output.isString, let encoded = output.toString(), let bytes = decodeBytes(encoded) else {
                throw Failure.invalidDecision
            }
            return .merged(bytes)
        case "remote_conflict":
            guard output.isUndefined else { throw Failure.invalidDecision }
            return .remoteConflict
        default:
            throw Failure.invalidDecision
        }
    }

    private static func encodeBytes(_ bytes: Data) -> String {
        bytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func decodeBytes(_ encoded: String) -> Data? {
        let standard = encoded.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - standard.utf8.count % 4) % 4)
        guard let bytes = Data(base64Encoded: standard + padding), encodeBytes(bytes) == encoded else { return nil }
        return bytes
    }
}
