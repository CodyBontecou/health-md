import CryptoKit
import Dispatch
import Foundation
import JavaScriptCore

/// Static failures only; no request, script, path, or JavaScript exception escapes.
public enum HealthMdAppleV8StepsJSONShadowHostError: String, Error, Sendable {
    case bundleUnavailable = "apple_json_bundle_unavailable"
    case bundleTooLarge = "apple_json_bundle_too_large"
    case initializationFailed = "apple_json_initialization_failed"
    case requestTooLarge = "apple_json_request_too_large"
    case requestRejected = "apple_json_request_rejected"
    case invalidHashExchange = "apple_json_invalid_hash_exchange"
    case invalidResult = "apple_json_invalid_result"
    case resultTooLarge = "apple_json_result_too_large"
    case closed = "apple_json_host_closed"
}

/// Explicit JSON-only shadow prerequisite, with no capture, destination, or engine authority.
/// The caller owns native plan validation before any effects. No normal app route uses this entry.
///
/// All JSC creation, evaluation and release occur on `queue`; no JSValue or callback is exported.
/// This synchronization is the basis of unchecked Sendable. Calls serialize, including close.
/// The bounded trusted-program pump is not an interruptible JavaScript execution deadline.
public final class HealthMdAppleV8StepsJSONShadowHost: @unchecked Sendable {
    public static let maximumRequestBytes = 4_096
    public static let maximumResultBytes = 4_096
    private static let maximumBundleBytes = 8 * 1_024 * 1_024
    private static let expectedHashCount = 2

    private let queue = DispatchQueue(label: "healthmd.javascript.apple-v8-json-shadow", qos: .utility)
    private var context: JSContext?
    private var host: JSValue?
    private var begin: JSValue?
    private var isClosed = false

    // Internal test access shares this one authoritative resource; not a caller-selected URL.
    static var packagedBundleURL: URL? {
        Bundle.module.url(forResource: "apple-v8-steps-json-plan-host", withExtension: "js")
    }

    /// Loads only the fixed offline resource produced by package-apple.mjs.
    public init() throws {
        guard let url = Self.packagedBundleURL else {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleUnavailable
        }
        let bytes: Data
        do {
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            bytes = try file.read(upToCount: Self.maximumBundleBytes + 1) ?? Data()
        } catch {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleUnavailable
        }
        guard bytes.count <= Self.maximumBundleBytes else {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleTooLarge
        }
        guard let script = String(data: bytes, encoding: .utf8) else {
            throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
        }
        try queue.sync {
            guard let candidate = JSContext() else {
                throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
            }
            // Suppress JavaScriptCore's default payload-bearing exception logging.
            candidate.exceptionHandler = { context, exception in context?.exception = exception }
            candidate.evaluateScript(script)
            guard candidate.exception == nil,
                  candidate.evaluateScript(Self.checkEnvironment)?.toBool() == true,
                  let program = candidate.objectForKeyedSubscript("HealthMdAppleV8StepsJsonPlanHost"),
                  let start = candidate.evaluateScript(Self.promiseDriver), candidate.exception == nil else {
                candidate.exception = nil
                throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
            }
            context = candidate
            host = program
            begin = start
        }
    }

    /// Copies the bounded request and returns exact plan UTF8 bytes without parsing/reserializing.
    /// Known domain refusal and preflight bounds leave this owner usable; protocol faults close it.
    public func plan(requestJSON: String) throws -> Data {
        try queue.sync {
            guard !isClosed, let context, let host, let begin else {
                throw HealthMdAppleV8StepsJSONShadowHostError.closed
            }
            guard requestJSON.utf8.prefix(Self.maximumRequestBytes + 1).count <= Self.maximumRequestBytes else {
                throw HealthMdAppleV8StepsJSONShadowHostError.requestTooLarge
            }
            do {
                return try execute(requestJSON, context: context, host: host, begin: begin)
            } catch let error as HealthMdAppleV8StepsJSONShadowHostError {
                context.exception = nil
                if error != .requestRejected { retire() }
                throw error
            } catch {
                retire()
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
            }
        }
    }

    /// Waits for an already executing request, releases all JSC references, and never reopens.
    public func close() {
        queue.sync { retire() }
    }

    private func retire() {
        isClosed = true
        begin = nil
        host = nil
        context = nil
    }

    deinit {
        queue.sync { retire() }
    }

    private func execute(_ request: String, context: JSContext, host: JSValue, begin: JSValue) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        guard let state = begin.call(withArguments: [request, Self.maximumResultBytes]), context.exception == nil else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
        }
        var hashes = 0
        for _ in 0..<32 {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult }
            switch status {
            case "pending":
                guard let input = try takeHashRequest(context: context, host: host) else {
                    context.evaluateScript("void 0")
                    continue
                }
                guard hashes < Self.expectedHashCount,
                      try takeHashRequest(context: context, host: host) == nil else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                }
                hashes += 1
                let digest = SHA256.hash(data: input).map { String(format: "%02x", $0) }.joined()
                host.invokeMethod("finishHash", withArguments: [digest])
                guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange }
            case "rejected":
                guard hashes == 0, try takeHashRequest(context: context, host: host) == nil,
                      state.objectForKeyedSubscript("value")?.isUndefined == true else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
                }
                throw HealthMdAppleV8StepsJSONShadowHostError.requestRejected
            case "tooLarge":
                throw HealthMdAppleV8StepsJSONShadowHostError.resultTooLarge
            case "fulfilled":
                guard hashes == Self.expectedHashCount, try takeHashRequest(context: context, host: host) == nil,
                      let value = state.objectForKeyedSubscript("value"), value.isString,
                      let text = value.toString(), context.exception == nil else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
                }
                guard text.utf8.prefix(Self.maximumResultBytes + 1).count <= Self.maximumResultBytes else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.resultTooLarge
                }
                return Data(text.utf8)
            default:
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
            }
        }
        throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
    }

    private func takeHashRequest(context: JSContext, host: JSValue) throws -> Data? {
        guard let value = host.invokeMethod("takeHashRequest", withArguments: []), context.exception == nil else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        if value.isNull { return nil }
        let maximumHexLength = 2 * Self.maximumResultBytes
        guard value.isString, let length = value.objectForKeyedSubscript("length"),
              length.toDouble() < Double(maximumHexLength), let text = value.toString(), context.exception == nil,
              text.utf8.count < maximumHexLength else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        let hex = Array(text.utf8)
        guard !hex.isEmpty, hex.count.isMultiple(of: 2) else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
        }
        var bytes = Data(capacity: hex.count / 2)
        for index in stride(from: 0, to: hex.count, by: 2) {
            guard let high = Self.nibble(hex[index]), let low = Self.nibble(hex[index + 1]) else {
                throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange
            }
            bytes.append((high << 4) | low)
        }
        return bytes
    }

    private static func nibble(_ byte: UInt8) -> UInt8? {
        switch byte {
        case 48...57: byte - 48
        case 97...102: byte - 87
        default: nil
        }
    }

    private static let checkEnvironment = """
    (() => {
      const host = globalThis.HealthMdAppleV8StepsJsonPlanHost;
      return typeof host?.execute === "function" && typeof host?.takeHashRequest === "function" &&
        typeof host?.finishHash === "function" && typeof globalThis.HealthMdAppleV8StepsJsonMarkdownPlanHost === "undefined" &&
        typeof globalThis.HealthMdRegistryHost === "undefined" && typeof globalThis.__healthmdRegistryComplete === "undefined" &&
        typeof globalThis.fetch === "undefined" && typeof globalThis.XMLHttpRequest === "undefined" &&
        typeof globalThis.require === "undefined" && typeof globalThis.crypto === "undefined";
    })()
    """

    private static let promiseDriver = """
    ((input, limit) => {
      const state = { status: "pending" };
      const promise = globalThis.HealthMdAppleV8StepsJsonPlanHost.execute(input);
      if (!(promise instanceof Promise)) return { status: "invalid" };
      promise.then(value => {
        if (typeof value !== "string") {
          state.status = "invalid";
        } else if (value.length > limit) {
          state.status = "tooLarge";
        } else {
          for (let i = 0; i < value.length; i++) {
            const c = value.charCodeAt(i);
            if (c >= 0xd800 && c <= 0xdbff) {
              const next = value.charCodeAt(++i);
              if (!(next >= 0xdc00 && next <= 0xdfff)) { state.status = "invalid"; return; }
            } else if (c >= 0xdc00 && c <= 0xdfff) { state.status = "invalid"; return; }
          }
          state.value = value;
          state.status = "fulfilled";
        }
      }, error => {
        state.status = error?.message === "apple_daily_plan_request_rejected" ? "rejected" : "invalid";
      });
      return state;
    })
    """
}
