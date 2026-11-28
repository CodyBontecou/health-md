import CryptoKit
import Foundation
import JavaScriptCore

/// Evaluates the file-backed Append comparison against caller-owned byte observations.
public enum HealthMdAppleFileBackedAppendHost {
    public enum Decision: Equatable, Sendable {
        case create(bytes: UInt64)
        case keep(bytes: UInt64)
        case append(bytes: UInt64)
    }

    public enum Failure: Error, Equatable, Sendable {
        case bundleUnavailable
        case initializationFailed
        case invalidRead
        case invalidDecision
    }

    public typealias ReadAt = (UInt64, Int) throws -> Data

    private static let maximumReadBytes = 128 * 1024
    private static let bundleBytes = 4_995
    private static let bundleSHA256 = "4382e3f7a0db092cb932e0591173ca1ed64b4bb4eee85de38959d29d969db45b"

    public static func plan(
        destinationBytes: UInt64?, sourceBytes: UInt64,
        readDestination: @escaping ReadAt, readSource: @escaping ReadAt,
        checkingCancellation: @escaping () -> Bool = { false }
    ) throws -> Decision {
        if checkingCancellation() { throw CancellationError() }
        guard let url = Bundle.module.url(forResource: "apple-file-backed-append-swift-host", withExtension: "js"),
              let file = try? FileHandle(forReadingFrom: url) else {
            throw Failure.bundleUnavailable
        }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: bundleBytes + 1), bytes.count == bundleBytes,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == bundleSHA256,
              let script = String(data: bytes, encoding: .utf8), let context = JSContext() else {
            throw Failure.initializationFailed
        }
        // The context and synchronous reader callbacks stay on this call's thread.
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(script)
        let driver = context.evaluateScript("""
        ((destination, source, read, cancelled) => {
          const state = { done: false };
          globalThis.HealthMdAppleFileBackedAppendSwiftHost.execute(destination, source, read, cancelled).then(
            result => { state.result = result; state.done = true; },
            () => { state.done = true; }
          );
          return state;
        })
        """)
        guard context.exception == nil, let driver else { throw Failure.initializationFailed }

        var failedRead = false
        let read: @convention(block) (String, String, Int) -> String? = { side, offset, length in
            if failedRead || checkingCancellation() { return nil }
            let observedBytes: UInt64?
            let reader: ReadAt
            switch side {
            case "destination": (observedBytes, reader) = (destinationBytes, readDestination)
            case "source": (observedBytes, reader) = (sourceBytes, readSource)
            default:
                failedRead = true
                return nil
            }
            guard let observedBytes, let start = UInt64(offset), String(start) == offset,
                  (1...maximumReadBytes).contains(length), start <= observedBytes,
                  UInt64(length) <= observedBytes - start,
                  let bytes = try? reader(start, length), bytes.count == length else {
                failedRead = true
                return nil
            }
            return hex(bytes)
        }
        let cancelled: @convention(block) () -> Bool = { checkingCancellation() }
        let destination: Any = destinationBytes.map { String($0) } as Any? ?? NSNull()
        guard let state = driver.call(withArguments: [destination, String(sourceBytes), read, cancelled]) else {
            throw Failure.invalidDecision
        }
        for _ in 0..<1024 {
            if checkingCancellation() { throw CancellationError() }
            if failedRead { throw Failure.invalidRead }
            guard context.exception == nil else { throw Failure.invalidDecision }
            if state.objectForKeyedSubscript("done")?.toBool() == true {
                return try decision(state.objectForKeyedSubscript("result"), destinationBytes, sourceBytes)
            }
            context.evaluateScript("void 0")
        }
        throw Failure.invalidDecision
    }

    private static func decision(_ result: JSValue?, _ destination: UInt64?, _ source: UInt64) throws -> Decision {
        guard let action = result?.objectForKeyedSubscript("action"), action.isString,
              let size = result?.objectForKeyedSubscript("outputBytes"), size.isString,
              let decimal = size.toString(), let bytes = UInt64(decimal), String(bytes) == decimal else {
            throw Failure.invalidDecision
        }
        if destination == nil, action.toString() == "create", bytes == source {
            return .create(bytes: bytes)
        }
        guard let destination else { throw Failure.invalidDecision }
        switch action.toString() {
        case "keep":
            if bytes == destination && (destination == source || (destination >= source && destination - source >= 2)) {
                return .keep(bytes: bytes)
            }
        case "append":
            if bytes >= destination, bytes - destination >= 2, bytes - destination - 2 == source {
                return .append(bytes: bytes)
            }
        default:
            break
        }
        throw Failure.invalidDecision
    }

    private static func hex(_ data: Data) -> String {
        let digits = Array("0123456789abcdef".utf8)
        var encoded = [UInt8]()
        encoded.reserveCapacity(data.count * 2)
        for byte in data {
            encoded.append(digits[Int(byte >> 4)])
            encoded.append(digits[Int(byte & 15)])
        }
        return String(decoding: encoded, as: UTF8.self)
    }
}
