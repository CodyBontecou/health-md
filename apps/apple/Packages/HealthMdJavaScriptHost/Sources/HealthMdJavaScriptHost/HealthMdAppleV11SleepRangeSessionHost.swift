import CryptoKit
import Dispatch
import Foundation
import JavaScriptCore

public enum HealthMdAppleV11SleepRangeSessionHostError: String, Error, Sendable {
    case bundleUnavailable = "javascript_bundle_unavailable"
    case invalidBundle = "javascript_invalid_bundle"
    case requestTooLarge = "javascript_request_too_large"
    case invalidRequest = "javascript_invalid_request"
    case invalidResult = "javascript_invalid_result"
    case closed = "javascript_host_closed"
    case unsupportedAuthority = "unsupported_authority"
    case unsupportedScope = "unsupported_semantic_scope"
    case invalidSequence = "semantic_sequence_invalid"
    case terminal = "semantic_session_terminal"
}

/// A cooperative cancellation signal containing no payload or other host capability.
public final class HealthMdAppleV11SleepRangeCancellation: @unchecked Sendable {
    private let lock = NSLock()
    private var requested = false

    public init() {}

    public func cancel() {
        lock.withLock { requested = true }
    }

    fileprivate func isCancelled() -> Bool {
        lock.withLock { requested }
    }
}

/// A bounded Apple v11 sleep and workout range comparison session for the pinned registries.
/// Native callers retain capture and policy authority. All JSC values live on `queue`.
public final class HealthMdAppleV11SleepRangeSessionHost: @unchecked Sendable {
    private typealias Failure = HealthMdAppleV11SleepRangeSessionHostError
    private static let maximumInputBytes = 24_576
    // A completed range can contain up to 24 values per owner date and the workout type union.
    private static let maximumResultBytes = 524_288
    private static let maximumBundleBytes = 131_072
    private static let bundleDigest = "3712613b84abec27fc51289e6616fad40ef27bea26db4b9b162b263abb37aa10"
    private let queue = DispatchQueue(label: "healthmd.javascript.apple-v11-sleep-range", qos: .utility)
    private var context: JSContext?
    private var driver: JSValue?

    public init(configuration: Data) throws {
        let input = try Self.input(configuration)
        guard let url = Bundle.module.url(forResource: "apple-v11-sleep-range-session-callable-host", withExtension: "js") else {
            throw Failure.bundleUnavailable
        }
        let bundle: Data
        do {
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            bundle = try file.read(upToCount: Self.maximumBundleBytes + 1) ?? Data()
        } catch {
            throw Failure.bundleUnavailable
        }
        guard bundle.count <= Self.maximumBundleBytes,
              SHA256.hash(data: bundle).map({ String(format: "%02x", $0) }).joined() == Self.bundleDigest,
              let script = String(data: bundle, encoding: .utf8) else {
            throw Failure.invalidBundle
        }

        try queue.sync {
            guard let candidate = JSContext() else { throw Failure.invalidBundle }
            candidate.exceptionHandler = { context, exception in context?.exception = exception }
            candidate.evaluateScript(script)
            guard candidate.exception == nil,
                  let start = candidate.evaluateScript(Self.promiseDriver), start.isObject, !start.isNull,
                  candidate.exception == nil else {
                candidate.exception = nil
                throw Failure.invalidBundle
            }
            let result = try Self.execute(context: candidate, driver: start, open: true, input: input, isCancelled: { false })
            guard result == Data("open".utf8) else { throw Failure.invalidResult }
            context = candidate
            driver = start
        }
    }

    /// Accepts one semantic input batch and returns the original compact UTF-8 result bytes.
    /// A cancellation produces the original semantic cancellation envelope.
    public func accept(_ batch: Data, cancellation: HealthMdAppleV11SleepRangeCancellation? = nil) throws -> Data {
        try accept(batch, checkingCancellation: { cancellation?.isCancelled() ?? false })
    }

    // The only native callback passed to JavaScript is scoped to the invocation.
    // Package tests use the same bridge with a deterministic cancellation probe.
    func accept(_ batch: Data, checkingCancellation: @escaping @Sendable () -> Bool) throws -> Data {
        try queue.sync {
            guard let context, let driver else { throw Failure.closed }
            let input = try Self.input(batch)
            do {
                return try Self.execute(context: context, driver: driver, open: false,
                                        input: input, isCancelled: checkingCancellation)
            } catch let failure as Failure {
                if failure == .invalidResult { retire() }
                throw failure
            }
        }
    }

    /// Waits for the current invocation, releases the session and permanently closes this owner.
    public func close() {
        queue.sync { retire() }
    }

    deinit {
        queue.sync { retire() }
    }

    private func retire() {
        context?.exception = nil
        context?.evaluateScript("globalThis.HealthMdAppleV11SleepRangeSessionCallableHost.close()")
        context?.exception = nil
        driver = nil
        context = nil
    }

    private static func input(_ data: Data) throws -> String {
        guard data.count <= maximumInputBytes else { throw Failure.requestTooLarge }
        let text = String(decoding: data, as: UTF8.self)
        // Reject malformed UTF-8 without stripping a BOM before the semantic parser sees it.
        guard data.elementsEqual(text.utf8) else { throw Failure.invalidRequest }
        return text
    }

    private static func execute(
        context: JSContext, driver: JSValue, open: Bool, input: String,
        isCancelled: @escaping @Sendable () -> Bool
    ) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        let probe: @convention(block) () -> Bool = { isCancelled() }
        guard let state = driver.call(withArguments: [open, input, probe, maximumResultBytes]),
              context.exception == nil else { throw Failure.invalidResult }
        for _ in 0..<32 {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw Failure.invalidResult }
            switch status {
            case "pending":
                context.evaluateScript("void 0")
            case "ready":
                guard let value = state.objectForKeyedSubscript("value"), value.isString,
                      let text = value.toString(), text.utf8.count <= maximumResultBytes,
                      context.exception == nil else { throw Failure.invalidResult }
                return Data(text.utf8)
            case "refused":
                let code = state.objectForKeyedSubscript("code")?.toString()
                switch code {
                case Failure.unsupportedAuthority.rawValue: throw Failure.unsupportedAuthority
                case Failure.unsupportedScope.rawValue: throw Failure.unsupportedScope
                case Failure.invalidSequence.rawValue: throw Failure.invalidSequence
                case Failure.terminal.rawValue: throw Failure.terminal
                default: throw Failure.invalidResult
                }
            default: throw Failure.invalidResult
            }
        }
        throw Failure.invalidResult
    }

    private static let promiseDriver = """
    (() => {
      const host = globalThis.HealthMdAppleV11SleepRangeSessionCallableHost;
      if (typeof host?.open !== "function" || typeof host?.accept !== "function" ||
          typeof host?.close !== "function" || typeof globalThis.fetch !== "undefined" ||
          typeof globalThis.XMLHttpRequest !== "undefined" || typeof globalThis.require !== "undefined" ||
          typeof globalThis.crypto !== "undefined" || typeof globalThis.HealthMdRegistryHost !== "undefined") {
        return null;
      }
      return (open, input, probe, limit) => {
        const state = {status: "pending"};
        const pending = open ? host.open(input) : host.accept(input, probe);
        if (!(pending instanceof Promise)) return {status: "invalid"};
        pending.then(value => {
          if (typeof value !== "string" || value.length > limit) {
            state.status = "invalid";
            return;
          }
          state.value = value;
          state.status = "ready";
        }, error => {
          state.code = error?.message;
          state.status = "refused";
        });
        return state;
      };
    })()
    """
}
