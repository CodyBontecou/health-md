import Dispatch
import Foundation
import JavaScriptCore

/// Failures intentionally carry no script, request, path, or JavaScript exception details.
public enum HealthMdJavaScriptHostError: String, Error, Sendable {
    case bundleUnavailable = "javascript_bundle_unavailable"
    case bundleTooLarge = "javascript_bundle_too_large"
    case initializationFailed = "javascript_initialization_failed"
    case requestTooLarge = "javascript_request_too_large"
    case executionFailed = "javascript_execution_failed"
    case invalidResult = "javascript_invalid_result"
    case resultTooLarge = "javascript_result_too_large"
    case disposed = "javascript_host_disposed"
}

/// A headless Apple JavaScriptCore host for the bounded registry operation.
///
/// All JavaScriptCore references, including creation and destruction, are confined to
/// `queue`. The unchecked Sendable conformance rests on that synchronization: callers
/// never receive a JSContext or JSValue. No native functions or objects are exported.
/// This is the macOS host feasibility boundary, not evidence for a mobile RN runtime.
public final class HealthMdJavaScriptHost: @unchecked Sendable {
    public static let maximumRequestBytes = 1_024
    public static let maximumResultBytes = 2 * 1_024 * 1_024
    public static let maximumBundleBytes = 8 * 1_024 * 1_024

    private let queue = DispatchQueue(label: "healthmd.javascript.registry", qos: .utility)
    private var context: JSContext?
    private var isDisposed = false

    /// Uses the offline artifact embedded in this Swift package, never a runtime download.
    public convenience init() throws {
        guard let bundle = Bundle.module.url(forResource: "registry-host", withExtension: "js") else {
            throw HealthMdJavaScriptHostError.bundleUnavailable
        }
        try self.init(bundleURL: bundle)
    }

    public init(bundleURL: URL) throws {
        guard bundleURL.isFileURL else {
            throw HealthMdJavaScriptHostError.bundleUnavailable
        }
        // Read no more than the bound plus one byte; do not map an unbounded file.
        let data: Data
        do {
            let file = try FileHandle(forReadingFrom: bundleURL)
            defer { try? file.close() }
            data = try file.read(upToCount: Self.maximumBundleBytes + 1) ?? Data()
        } catch {
            throw HealthMdJavaScriptHostError.bundleUnavailable
        }
        guard data.count <= Self.maximumBundleBytes else {
            throw HealthMdJavaScriptHostError.bundleTooLarge
        }
        guard let script = String(data: data, encoding: .utf8) else {
            throw HealthMdJavaScriptHostError.initializationFailed
        }
        try queue.sync {
            guard let candidate = JSContext() else {
                throw HealthMdJavaScriptHostError.initializationFailed
            }
            // Prevent JavaScriptCore's default exception handler from logging payloads.
            candidate.exceptionHandler = { context, exception in
                context?.exception = exception
            }
            candidate.evaluateScript(script)
            guard candidate.exception == nil,
                  let host = candidate.objectForKeyedSubscript("HealthMdRegistryHost"),
                  host.isObject,
                  candidate.evaluateScript("typeof HealthMdRegistryHost.execute === 'function'")?.toBool() == true,
                  candidate.exception == nil else {
                candidate.exception = nil
                throw HealthMdJavaScriptHostError.initializationFailed
            }
            context = candidate
        }
    }

    /// Calls the packaged `HealthMdRegistryHost.execute` with one opaque JSON string.
    /// The host deliberately does not parse or reserialize the result.
    public func evaluateRegistryRequest(_ requestJSON: String) throws -> String {
        try queue.sync {
            guard !isDisposed, let context else {
                throw HealthMdJavaScriptHostError.disposed
            }
            guard requestJSON.utf8.prefix(Self.maximumRequestBytes + 1).count <= Self.maximumRequestBytes else {
                throw HealthMdJavaScriptHostError.requestTooLarge
            }
            context.exception = nil
            let result = context.objectForKeyedSubscript("HealthMdRegistryHost")?
                .invokeMethod("execute", withArguments: [requestJSON])
            guard context.exception == nil else {
                context.exception = nil
                throw HealthMdJavaScriptHostError.executionFailed
            }
            guard let result, result.isString else {
                throw HealthMdJavaScriptHostError.invalidResult
            }
            // Bound the UTF-16 length before making a Swift copy, then verify UTF-8.
            guard let length = result.objectForKeyedSubscript("length"),
                  length.toDouble() <= Double(Self.maximumResultBytes) else {
                throw HealthMdJavaScriptHostError.resultTooLarge
            }
            guard let text = result.toString() else {
                throw HealthMdJavaScriptHostError.invalidResult
            }
            guard text.utf8.count <= Self.maximumResultBytes else {
                throw HealthMdJavaScriptHostError.resultTooLarge
            }
            return text
        }
    }

    /// Serializes with pending requests; after return the context is released.
    public func dispose() {
        queue.sync {
            isDisposed = true
            context = nil
        }
    }

    deinit {
        queue.sync { context = nil }
    }
}
