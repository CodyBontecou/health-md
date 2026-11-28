import CryptoKit
import Foundation
import JavaScriptCore

/// Assembles a patch from the physical blocks and capture admitted by the native parser.
public enum HealthMdAppleScopedNotePatchHost {
    public struct Input: Decodable, Sendable {
        public enum Profile: String, Decodable, Sendable {
            case v8 = "apple-v8"
            case v11 = "apple-v11"
        }

        public struct Property: Decodable, Sendable {
            let key: String
            let text: String

            public init(key: String, text: String) {
                self.key = key
                self.text = text
            }
        }

        let profile: Profile
        let recordJson: String
        let properties: [Property]
        let selectedProperties: [String]
        let markdownBody: String
        let injectSections: Bool

        public init(
            profile: Profile, recordJSON: String, properties: [Property], selectedProperties: [String],
            markdownBody: String, injectSections: Bool
        ) {
            self.profile = profile
            self.recordJson = recordJSON
            self.properties = properties
            self.selectedProperties = selectedProperties
            self.markdownBody = markdownBody
            self.injectSections = injectSections
        }
    }

    public enum Failure: Error, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidInput
        case rejected
    }

    private static let bundleBytes = 7_312
    private static let bundleSHA256 = "24842b1649655b68a3a1326f6bb51ab18958ff7e951b1090eb6be818b0f440ad"
    private static let maximumBytes = 8 * 1024 * 1024

    public static func prepare(_ input: Input) throws -> String {
        guard input.recordJson.utf8.prefix(maximumBytes + 1).count <= maximumBytes,
              input.markdownBody.utf8.prefix(maximumBytes + 1).count <= maximumBytes,
              input.selectedProperties.count <= 512,
              input.selectedProperties.allSatisfy({ $0.utf8.prefix(129).count <= 128 }) else {
            throw Failure.invalidInput
        }
        var remainingTextBytes = maximumBytes
        // Native normalization can expand a parsed key beyond its source spelling.
        var remainingKeyBytes = 4 * maximumBytes
        for property in input.properties {
            let textBytes = property.text.utf8.prefix(remainingTextBytes + 1).count
            let keyBytes = property.key.utf8.prefix(remainingKeyBytes + 1).count
            guard textBytes > 0, textBytes <= remainingTextBytes,
                  keyBytes <= remainingKeyBytes else { throw Failure.invalidInput }
            remainingTextBytes -= textBytes
            remainingKeyBytes -= keyBytes
        }
        guard let url = Bundle.module.url(forResource: "apple-scoped-note-patch-host", withExtension: "js"),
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
              let host = context.objectForKeyedSubscript("HealthMdAppleScopedNotePatchHost") else {
            throw Failure.initializationFailed
        }
        let request: [String: Any] = [
            "profile": input.profile.rawValue, "recordJson": input.recordJson,
            "properties": input.properties.map { ["key": $0.key, "text": $0.text] },
            "selectedProperties": input.selectedProperties, "markdownBody": input.markdownBody,
            "injectSections": input.injectSections,
        ]
        guard let output = host.invokeMethod("prepare", withArguments: [request]), context.exception == nil,
              output.isString, let patch = output.toString(),
              patch.utf8.prefix(maximumBytes + 1).count <= maximumBytes else { throw Failure.rejected }
        return patch
    }
}
