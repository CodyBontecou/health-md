import CryptoKit
import Foundation
import JavaScriptCore

/// Call-scoped JavaScriptCore runner for the private Apple v11 mixed preview.
public enum HealthMdAppleV11MixedPlanHost {
    public static let maximumResultBytes = 4 * 1024 * 1024
    private static let maximumDailyRequestBytes = 2 * 1024 * 1024
    private static let maximumRangeRequestBytes = 256 * 1024
    private static let maximumHashes = 256
    private static let bundleBytes = 988_680
    private static let bundleSHA256 = "9573bc8a314f9dc6b6a52a8c957f91bd2af7615e502b79e5eca3320d5cdf2f26"

    public static func plan(
        dailyJSON: String, rangeJSON: String, checkingCancellation: @escaping @Sendable () -> Bool = { false }
    ) throws -> Data {
        if checkingCancellation() { throw CancellationError() }
        guard dailyJSON.utf8.prefix(maximumDailyRequestBytes + 1).count <= maximumDailyRequestBytes,
              rangeJSON.utf8.prefix(maximumRangeRequestBytes + 1).count <= maximumRangeRequestBytes else {
            throw HealthMdAppleV8StepsJSONShadowHostError.requestRejected
        }
        guard let url = Bundle.module.url(forResource: "apple-v11-mixed-plan-host", withExtension: "js"),
              let file = try? FileHandle(forReadingFrom: url) else {
            throw HealthMdAppleV8StepsJSONShadowHostError.bundleUnavailable
        }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: bundleBytes + 1), bytes.count == bundleBytes,
              digest(bytes) == bundleSHA256, let script = String(data: bytes, encoding: .utf8),
              let context = JSContext() else {
            throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed
        }
        // The context and its callbacks remain on the calling thread for this operation.
        context.exceptionHandler = { context, exception in context?.exception = exception }
        context.evaluateScript(script)
        guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.initializationFailed }

        var hashes = 0
        var failedHash = false
        let hash: @convention(block) (String) -> String? = { hex in
            if checkingCancellation() { return nil }
            guard !failedHash, hashes < maximumHashes, let input = hashBytes(hex) else {
                failedHash = true
                return nil
            }
            hashes += 1
            return digest(input)
        }
        let cancelled: @convention(block) () -> Bool = { checkingCancellation() }
        let driver = context.evaluateScript("""
        ((daily, range, hash, cancelled, limit) => {
          const state = { done: false };
          globalThis.HealthMdAppleV11MixedPlanHost.execute(daily, range, hash, cancelled).then(
            result => {
              if (typeof result === "string" && result.length <= limit) state.result = result;
              state.done = true;
            },
            () => { state.done = true; }
          );
          return state;
        })
        """)
        guard let state = driver?.call(withArguments: [dailyJSON, rangeJSON, hash, cancelled, maximumResultBytes]),
              context.exception == nil else {
            throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
        }
        for _ in 0..<1024 {
            if checkingCancellation() { throw CancellationError() }
            if failedHash { throw HealthMdAppleV8StepsJSONShadowHostError.invalidHashExchange }
            guard context.exception == nil else { throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult }
            if state.objectForKeyedSubscript("done")?.toBool() == true {
                guard let value = state.objectForKeyedSubscript("result"), value.isString,
                      let string = value.toString() else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.requestRejected
                }
                guard string.utf8.prefix(maximumResultBytes + 1).count <= maximumResultBytes else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.resultTooLarge
                }
                let result = Data(string.utf8)
                guard let object = (try? JSONSerialization.jsonObject(with: result)) as? [String: Any],
                      let items = object["items"] as? [[String: Any]], (2...128).contains(items.count),
                      hashes == 2 * items.count else {
                    throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
                }
                if checkingCancellation() { throw CancellationError() }
                return result
            }
            context.evaluateScript("void 0")
        }
        throw HealthMdAppleV8StepsJSONShadowHostError.invalidResult
    }

    private static func hashBytes(_ hex: String) -> Data? {
        let count = hex.utf8.prefix(2 * maximumDailyRequestBytes + 1).count
        guard count > 0, count <= 2 * maximumDailyRequestBytes, count.isMultiple(of: 2) else { return nil }
        var bytes = Data(capacity: count / 2)
        var first: UInt8?
        for digit in hex.utf8 {
            let nibble: UInt8
            switch digit {
            case 48...57: nibble = digit - 48
            case 97...102: nibble = digit - 87
            default: return nil
            }
            if let high = first {
                bytes.append(high * 16 + nibble)
                first = nil
            } else {
                first = nibble
            }
        }
        return bytes
    }

    private static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}
