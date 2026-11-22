import CryptoKit
import Dispatch
import Foundation
import JavaScriptCore

enum HealthMdAppleV11WorkoutRangeHostError: String, Error, Sendable {
    case bundleUnavailable
    case invalidBundle
    case requestTooLarge
    case invalidRequest
    case requestRejected
    case invalidResult
    case closed
    case unsupportedAuthority = "unsupported_authority"
    case unsupportedScope = "unsupported_scope"
    case invalidSemanticBatch = "invalid_semantic_batch"
}

/// Owns one packaged registry-v3 workout comparison context.
/// All JavaScriptCore references are confined to the serial queue.
final class HealthMdAppleV11WorkoutRangeHost: @unchecked Sendable {
    private typealias Failure = HealthMdAppleV11WorkoutRangeHostError
    private static let maximumRequestBytes = 12_288
    private static let maximumResultBytes = 4_096
    private static let bundleBytes = 48_469
    private static let bundleSHA256 = "86c051ae522725285493c5ea7eaf7203bab6fde727ad73f2824cda06127958a4"

    private let queue = DispatchQueue(label: "healthmd.javascript.apple-v11-workout-range", qos: .utility)
    private var context: JSContext?
    private var driver: JSValue?

    init() throws {
        guard let url = Bundle.module.url(forResource: "apple-v11-workout-range-semantics-host", withExtension: "js") else {
            throw Failure.bundleUnavailable
        }
        let bundle: Data
        do {
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            bundle = try file.read(upToCount: Self.bundleBytes + 1) ?? Data()
        } catch {
            throw Failure.bundleUnavailable
        }
        guard bundle.count == Self.bundleBytes,
              SHA256.hash(data: bundle).map({ String(format: "%02x", $0) }).joined() == Self.bundleSHA256,
              let script = String(data: bundle, encoding: .utf8) else {
            throw Failure.invalidBundle
        }
        try queue.sync {
            guard let candidate = JSContext() else { throw Failure.invalidBundle }
            candidate.exceptionHandler = { context, exception in context?.exception = exception }
            candidate.evaluateScript(script)
            guard candidate.exception == nil,
                  let start = candidate.evaluateScript(Self.promiseDriver), start.isObject, !start.isNull,
                  candidate.exception == nil else { throw Failure.invalidBundle }
            context = candidate
            driver = start
        }
    }

    /// Returns the unchanged projection bytes for a closed UTF-8 configuration and batch frame.
    /// A rejected input or domain refusal leaves this host available for another call.
    func project(_ request: Data) throws -> Data {
        try queue.sync {
            guard let context, let driver else { throw Failure.closed }
            guard request.count <= Self.maximumRequestBytes else { throw Failure.requestTooLarge }
            let input = String(decoding: request, as: UTF8.self)
            guard request.elementsEqual(input.utf8) else { throw Failure.invalidRequest }
            do {
                return try Self.execute(input, context: context, driver: driver)
            } catch let failure as Failure {
                if failure == .invalidResult { retire() }
                throw failure
            }
        }
    }

    func close() {
        queue.sync { retire() }
    }

    deinit {
        queue.sync { retire() }
    }

    private func retire() {
        context?.exception = nil
        driver = nil
        context = nil
    }

    private static func execute(_ input: String, context: JSContext, driver: JSValue) throws -> Data {
        context.exception = nil
        defer { context.exception = nil }
        guard let state = driver.call(withArguments: [input, maximumResultBytes]), context.exception == nil else {
            throw Failure.invalidResult
        }
        for _ in 0..<32 {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw Failure.invalidResult }
            switch status {
            case "pending":
                context.evaluateScript("void 0")
            case "rejected":
                throw Failure.requestRejected
            case "ready":
                guard let value = state.objectForKeyedSubscript("value"), value.isString,
                      let text = value.toString(), text.utf8.count <= maximumResultBytes,
                      context.exception == nil else { throw Failure.invalidResult }
                switch text {
                case #"{"error":"unsupported_authority"}"#: throw Failure.unsupportedAuthority
                case #"{"error":"unsupported_scope"}"#: throw Failure.unsupportedScope
                case #"{"error":"invalid_semantic_batch"}"#: throw Failure.invalidSemanticBatch
                default:
                    guard text.hasPrefix(#"{"calendar_time_zone":"#) else { throw Failure.invalidResult }
                    return Data(text.utf8)
                }
            default:
                throw Failure.invalidResult
            }
        }
        throw Failure.invalidResult
    }

    private static let promiseDriver = """
    (() => {
      const host = globalThis.HealthMdAppleV11WorkoutRangeSemanticsHost;
      if (typeof host?.execute !== "function" || typeof host?.takeHashRequest !== "function" ||
          typeof globalThis.fetch !== "undefined" || typeof globalThis.XMLHttpRequest !== "undefined" ||
          typeof globalThis.require !== "undefined" || typeof globalThis.crypto !== "undefined" ||
          typeof globalThis.HealthMdRegistryHost !== "undefined") return null;
      return (input, limit) => {
        const state = {status: "pending"};
        const pending = host.execute(input);
        if (!(pending instanceof Promise)) return {status: "invalid"};
        pending.then(value => {
          if (typeof value !== "string" || value.length > limit || host.takeHashRequest() !== null) {
            state.status = "invalid";
            return;
          }
          state.value = value;
          state.status = "ready";
        }, error => {
          state.status = error?.message === "apple_v11_workout_range_request_rejected" ? "rejected" : "invalid";
        });
        return state;
      };
    })()
    """
}
