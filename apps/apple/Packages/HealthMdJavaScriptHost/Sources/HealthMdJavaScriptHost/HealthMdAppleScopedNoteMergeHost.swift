import CryptoKit
import Foundation
import JavaScriptCore

/// Composes a note from the existing text and a natively admitted scoped capture.
public enum HealthMdAppleScopedNoteMergeHost {
    public struct Input: Decodable, Sendable {
        public enum Profile: String, Decodable, Sendable {
            case v8 = "apple-v8"
            case v11 = "apple-v11"
        }

        let profile: Profile
        let existing: String
        let patch: String
        let injectSections: Bool

        public init(profile: Profile, existing: String, patch: String, injectSections: Bool) {
            self.profile = profile
            self.existing = existing
            self.patch = patch
            self.injectSections = injectSections
        }
    }

    public enum Failure: Error, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidInput
        case rejected
    }

    private static let bundleBytes = 63_786
    private static let bundleSHA256 = "7695321d7cc4ef4982202bf48ef2ddafddcc16f78f1f8aa2b589bc5f909b25f6"
    private static let maximumBytes = 8 * 1024 * 1024

    public static func merge(_ input: Input) throws -> String {
        guard input.existing.utf8.prefix(maximumBytes + 1).count <= maximumBytes,
              input.patch.utf8.prefix(maximumBytes + 1).count <= maximumBytes else { throw Failure.invalidInput }
        guard let url = Bundle.module.url(forResource: "apple-scoped-note-merge-host", withExtension: "js"),
              let file = try? FileHandle(forReadingFrom: url) else { throw Failure.bundleUnavailable }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: bundleBytes + 1), bytes.count == bundleBytes,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == bundleSHA256,
              let script = String(data: bytes, encoding: .utf8), let context = JSContext() else {
            throw Failure.initializationFailed
        }
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(script)
        guard context.exception == nil,
              let host = context.objectForKeyedSubscript("HealthMdAppleScopedNoteMergeHost") else {
            throw Failure.initializationFailed
        }
        let request: [String: Any] = [
            "profile": input.profile.rawValue, "existing": input.existing,
            "patch": input.patch, "injectSections": input.injectSections,
        ]
        guard let output = host.invokeMethod("merge", withArguments: [request]), context.exception == nil,
              output.isString, let merged = output.toString(),
              merged.utf8.prefix(maximumBytes + 1).count <= maximumBytes else { throw Failure.rejected }
        return merged
    }
}
