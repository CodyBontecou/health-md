import CryptoKit
import Foundation
import JavaScriptCore

/// Runs the inline Append planner over text already decoded by its native owner.
public enum HealthMdAppleInlineAppendHost {
    public enum Action: String, Sendable {
        case create
        case keep
        case append
    }

    public struct Decision: Sendable {
        public let action: Action
        public let content: String
    }

    public enum Failure: Error, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidDecision
    }

    private static let bundleBytes = 1_812
    private static let bundleSHA256 = "7df1cfbc35e18164e5afca8589660d2d4c899c6e9788e1d8028c8ca0224b74c2"

    public static func plan(existing: String?, incoming: String) throws -> Decision {
        guard let url = Bundle.module.url(forResource: "apple-inline-append-host", withExtension: "js"),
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
        ((existing, incoming) => globalThis.HealthMdAppleInlineAppendHost.plan({ existing, incoming }))
        """)
        guard context.exception == nil, let driver else { throw Failure.initializationFailed }
        let destination: Any = existing as Any? ?? NSNull()
        guard let result = driver.call(withArguments: [destination, incoming]),
              context.exception == nil,
              let actionValue = result.objectForKeyedSubscript("action"), actionValue.isString,
              let actionName = actionValue.toString(), let action = Action(rawValue: actionName),
              let contentValue = result.objectForKeyedSubscript("content"), contentValue.isString,
              let content = contentValue.toString() else {
            throw Failure.invalidDecision
        }
        let expected: String
        switch (action, existing) {
        case (.create, nil): expected = incoming
        case (.keep, let prior?): expected = prior
        case (.append, let prior?): expected = prior + "\n\n" + incoming
        default: throw Failure.invalidDecision
        }
        guard content.utf8.elementsEqual(expected.utf8) else { throw Failure.invalidDecision }
        return Decision(action: action, content: content)
    }
}
