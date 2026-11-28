import CryptoKit
import Foundation
import JavaScriptCore

/// Evaluates a Markdown Update over text already decoded by the native destination owner.
public enum HealthMdAppleMarkdownUpdateHost {
    public enum Decision: Sendable {
        case merged(String)
        case rejected
    }

    public enum Failure: Error, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidDecision
    }

    private static let bundleBytes = 47_261
    private static let bundleSHA256 = "98a6e3da48085b53f59c1f40ea906eb7c1926bf507a97139c2fc353c17735568"

    public static func plan(existing: String?, incoming: String, preservePreamble: Bool) throws -> Decision {
        guard let url = Bundle.module.url(forResource: "apple-markdown-update-host", withExtension: "js"),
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
        let driver = context.evaluateScript("""
        ((existing, incoming, preservePreamble) => existing === null
          ? { outcome: "merged", content: incoming }
          : globalThis.HealthMdAppleMarkdownUpdateHost.mergeAppleMarkdownUpdate(existing, incoming, preservePreamble))
        """)
        guard context.exception == nil, let driver else { throw Failure.initializationFailed }
        let destination: Any = existing as Any? ?? NSNull()
        guard let result = driver.call(withArguments: [destination, incoming, preservePreamble]),
              context.exception == nil,
              let outcome = result.objectForKeyedSubscript("outcome"), outcome.isString,
              let content = result.objectForKeyedSubscript("content") else {
            throw Failure.invalidDecision
        }
        switch outcome.toString() {
        case "merged":
            guard content.isString, let text = content.toString(),
                  existing != nil || text.utf8.elementsEqual(incoming.utf8) else {
                throw Failure.invalidDecision
            }
            return .merged(text)
        case "rejected":
            guard existing != nil, content.isUndefined else { throw Failure.invalidDecision }
            return .rejected
        default:
            throw Failure.invalidDecision
        }
    }
}
