#if os(macOS)
import Foundation
import JavaScriptCore

/// Executes only the closed synthetic bundle in an isolated, app-free JavaScript context.
struct SharedSetupCandidateTestHost {
    private let host: SharedSetupJavaScriptTestHost

    init(bundle: String) throws {
        host = try SharedSetupJavaScriptTestHost(bundle: bundle, driver: """
            typeof HealthMdSharedSetupCandidateHost?.execute === "function"
                ? ((source, request) => HealthMdSharedSetupCandidateHost.execute(source, request, "apple"))
                : undefined
            """)
    }

    func execute(source: String, request: String) throws -> Data {
        try host.execute(source, request)
    }
}

/// The Apple fixture host exposes only a byte-framed review and fixed rejection replies.
struct SharedSetupApplePreviewTestHost {
    struct Profile: Decodable, Equatable {
        let ok: Bool
        let bundleId: String
        let name: String
        let supportedMetricIds: [String]
        let unavailableMetricIds: [String]
        let destinationKind: String
        let destinationKindIsSupported: Bool
        let hasSchedule: Bool
        let hasAppleExtension: Bool
        let hasAndroidExtension: Bool
    }

    struct Preview: Equatable {
        let activeBundleId: String
        let profiles: [Profile]
    }

    enum PreviewError: Error, Equatable {
        case rejected(String)
        case invalidReply
    }

    private struct Reply: Decodable {
        let ok: Bool
        let reason: String?
        let activeBundleId: String?
        let profileCount: Int?

        func requireAccepted() throws {
            if !ok {
                guard let reason else { throw PreviewError.invalidReply }
                throw PreviewError.rejected(reason)
            }
        }
    }

    private struct Envelope<Result: Decodable>: Decodable {
        let ok: Bool
        let result: Result
    }

    private static let chunkBytes = 65_536
    private let host: SharedSetupJavaScriptTestHost

    init(bundle: String) throws {
        host = try SharedSetupJavaScriptTestHost(bundle: bundle, driver: """
            (() => {
                if (typeof HealthMdSharedSetupPreviewHost?.createControl !== "function" ||
                    typeof globalThis.HealthMdSharedSetupCandidateHost !== "undefined") return undefined;
                const observer = HealthMdSharedSetupPreviewHost.createControl({yieldToHost: async () => {}});
                return (control, chunk) => observer.execute(control, chunk);
            })()
            """)
    }

    func preview(_ input: Data) throws -> Preview {
        let opened: Reply = try exchange(phase: "open", fields: ["length": input.count])
        try opened.requireAccepted()
        for offset in stride(from: 0, to: input.count, by: Self.chunkBytes) {
            let lower = input.startIndex + offset
            let upper = input.startIndex + min(offset + Self.chunkBytes, input.count)
            let appended: Reply = try exchange(phase: "append", fields: ["offset": offset], chunk: input[lower..<upper])
            try appended.requireAccepted()
        }
        let summary: Reply = try exchange(phase: "finish")
        try summary.requireAccepted()
        guard let activeBundleId = summary.activeBundleId, let count = summary.profileCount, (1...100).contains(count)
        else { throw PreviewError.invalidReply }
        let profiles: [Profile] = try (0..<count).map { index in
            let profile: Profile = try exchange(phase: "profile", fields: ["index": index])
            guard profile.ok else { throw PreviewError.invalidReply }
            return profile
        }
        return Preview(activeBundleId: activeBundleId, profiles: profiles)
    }

    private func exchange<Result: Decodable>(
        phase: String, fields: [String: Int] = [:], chunk: Data = Data()
    ) throws -> Result {
        var control: [String: Any] = fields
        control["operation"] = "preview"
        control["phase"] = phase
        let json = String(decoding: try JSONSerialization.data(withJSONObject: control), as: UTF8.self)
        let reply = try host.execute(json, chunk.base64EncodedString())
        let envelope = try JSONDecoder().decode(Envelope<Result>.self, from: reply)
        guard envelope.ok else { throw PreviewError.invalidReply }
        return envelope.result
    }
}

private struct SharedSetupJavaScriptTestHost {
    enum Failure: Error {
        case invalidBundle
        case invalidReply
    }

    private static let maximumReplyBytes = 98_304
    private let context: JSContext
    private let driver: JSValue

    init(bundle: String, driver: String) throws {
        guard let context = JSContext() else { throw Failure.invalidBundle }
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(bundle)
        guard context.exception == nil, context.evaluateScript("""
            typeof globalThis.fetch === "undefined" &&
            typeof globalThis.XMLHttpRequest === "undefined" &&
            typeof globalThis.require === "undefined"
            """)?.toBool() == true, context.exception == nil,
              let driver = context.evaluateScript("""
            (() => {
                const execute = (\(driver));
                if (typeof execute !== "function") return undefined;
                return (first, second, limit) => {
                    const outcome = {};
                    execute(first, second).then(reply => {
                        if (typeof reply === "string" && reply.length <= limit) outcome.reply = reply;
                        else outcome.failed = true;
                    }, () => { outcome.failed = true; });
                    return outcome;
                };
            })()
            """), !driver.isUndefined, context.exception == nil else { throw Failure.invalidBundle }
        self.context = context
        self.driver = driver
    }

    func execute(_ first: String, _ second: String) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        guard let outcome = driver.call(withArguments: [first, second, Self.maximumReplyBytes])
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
