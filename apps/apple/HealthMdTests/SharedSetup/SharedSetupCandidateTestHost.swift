#if os(macOS)
import Foundation
import JavaScriptCore

/// Executes only the closed synthetic bundle in an isolated, app-free JavaScript context.
struct SharedSetupCandidateTestHost {
    enum Failure: Error {
        case invalidBundle
        case invalidReply
    }

    private static let maximumReplyBytes = 98_304
    private let context: JSContext
    private let driver: JSValue

    init(bundle: String) throws {
        guard let context = JSContext() else { throw Failure.invalidBundle }
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(bundle)
        guard context.exception == nil, context.evaluateScript("""
            typeof globalThis.HealthMdSharedSetupCandidateHost?.execute === "function" &&
            typeof globalThis.fetch === "undefined" &&
            typeof globalThis.XMLHttpRequest === "undefined" &&
            typeof globalThis.require === "undefined"
            """)?.toBool() == true, context.exception == nil,
              let driver = context.evaluateScript("""
            ({
                begin(source, request, limit) {
                    const outcome = {};
                    HealthMdSharedSetupCandidateHost.execute(source, request, "apple").then(reply => {
                        if (typeof reply === "string" && reply.length <= limit) outcome.reply = reply;
                        else outcome.failed = true;
                    }, () => { outcome.failed = true; });
                    return outcome;
                }
            })
            """), context.exception == nil else { throw Failure.invalidBundle }
        self.context = context
        self.driver = driver
    }

    func execute(source: String, request: String) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        guard let outcome = driver.invokeMethod("begin", withArguments: [source, request, Self.maximumReplyBytes])
        else { throw Failure.invalidReply }
        // The bundle has no external asynchronous resources. Returning to the JS context drains its microtasks.
        for _ in 0..<8 {
            guard context.exception == nil, outcome.forProperty("failed")?.toBool() != true
            else { throw Failure.invalidReply }
            if let reply = outcome.forProperty("reply"), reply.isString, let text = reply.toString() {
                guard text.utf8.count <= Self.maximumReplyBytes else { throw Failure.invalidReply }
                return Data(text.utf8)
            }
            context.evaluateScript("void 0")
        }
        throw Failure.invalidReply
    }
}
#endif
