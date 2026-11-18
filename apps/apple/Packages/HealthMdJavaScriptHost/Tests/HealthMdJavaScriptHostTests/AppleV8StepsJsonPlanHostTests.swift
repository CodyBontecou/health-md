import CryptoKit
import Foundation
import JavaScriptCore
import Testing

private enum AppleV8PlanHostFailure: Error, Equatable {
    case invalidBundle
    case requestTooLarge
    case resultTooLarge
    case promiseRejected
    case pendingPromise
    case invalidResponse
    case invalidHashExchange
}

private func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private struct AppleV8PlanTestHost {
    private static let maximumBytes = 4_096
    private static let expectedHashCount = 2

    struct Result {
        let plan: Data
        let hashedInputs: [Data]
    }

    private let context: JSContext
    private let host: JSValue
    private let begin: JSValue

    init(script: String) throws {
        guard let context = JSContext() else { throw AppleV8PlanHostFailure.invalidBundle }
        context.exceptionHandler = { context, exception in
            context?.exception = exception
        }
        context.evaluateScript(script)
        guard context.exception == nil,
              context.evaluateScript("""
              (() => {
                const host = globalThis.HealthMdAppleV8StepsJsonPlanHost;
                return typeof host?.execute === "function" &&
                  typeof host?.takeHashRequest === "function" &&
                  typeof host?.finishHash === "function" &&
                  typeof globalThis.HealthMdRegistryHost === "undefined" &&
                  typeof globalThis.__healthmdRegistryComplete === "undefined" &&
                  typeof globalThis.fetch === "undefined" &&
                  typeof globalThis.XMLHttpRequest === "undefined" &&
                  typeof globalThis.require === "undefined" &&
                  typeof globalThis.crypto === "undefined";
              })()
              """)?.toBool() == true,
              let host = context.objectForKeyedSubscript("HealthMdAppleV8StepsJsonPlanHost"),
              let begin = context.evaluateScript(Self.promiseDriver),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidBundle
        }
        self.context = context
        self.host = host
        self.begin = begin
    }

    // Only JS owns the Promise and its callbacks. Swift polls using fixed methods.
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
          state.value = value;
          state.status = "fulfilled";
        }
      }, () => {
        state.status = "rejected";
      });
      return state;
    })
    """

    func execute(_ request: String) throws -> Result {
        guard request.utf8.prefix(Self.maximumBytes + 1).count <= Self.maximumBytes else {
            throw AppleV8PlanHostFailure.requestTooLarge
        }
        context.exception = nil
        defer { context.exception = nil }
        guard let state = begin.call(withArguments: [request, Self.maximumBytes]),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidResponse
        }

        var hashedInputs: [Data] = []
        for _ in 0..<32 {
            let status = state.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
            switch status {
            case "pending":
                guard let input = try takeHashRequest() else {
                    // Permit another JS microtask turn without a timer or callback bridge.
                    context.evaluateScript("void 0")
                    continue
                }
                guard hashedInputs.count < Self.expectedHashCount else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                hashedInputs.append(input)
                host.invokeMethod("finishHash", withArguments: [sha256Hex(input)])
                guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
            case "rejected":
                guard hashedInputs.isEmpty, try takeHashRequest() == nil else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                throw AppleV8PlanHostFailure.promiseRejected
            case "tooLarge":
                throw AppleV8PlanHostFailure.resultTooLarge
            case "fulfilled":
                guard hashedInputs.count == Self.expectedHashCount, try takeHashRequest() == nil else {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                guard let value = state.objectForKeyedSubscript("value"),
                      value.isString, let text = value.toString(), context.exception == nil else {
                    throw AppleV8PlanHostFailure.invalidResponse
                }
                guard text.utf8.prefix(Self.maximumBytes + 1).count <= Self.maximumBytes else {
                    throw AppleV8PlanHostFailure.resultTooLarge
                }
                return Result(plan: Data(text.utf8), hashedInputs: hashedInputs)
            default:
                throw AppleV8PlanHostFailure.invalidResponse
            }
        }
        throw AppleV8PlanHostFailure.pendingPromise
    }

    private func takeHashRequest() throws -> Data? {
        guard let value = host.invokeMethod("takeHashRequest", withArguments: []),
              context.exception == nil else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        if value.isNull { return nil }
        let maximumHexLength = 2 * Self.maximumBytes
        guard value.isString, let length = value.objectForKeyedSubscript("length"),
              length.toDouble() < Double(maximumHexLength), let text = value.toString(),
              context.exception == nil, text.utf8.count < maximumHexLength else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        let hex = Array(text.utf8)
        guard !hex.isEmpty, hex.count.isMultiple(of: 2) else {
            throw AppleV8PlanHostFailure.invalidHashExchange
        }
        var bytes = Data(capacity: hex.count / 2)
        for index in stride(from: 0, to: hex.count, by: 2) {
            guard let high = Self.nibble(hex[index]), let low = Self.nibble(hex[index + 1]) else {
                throw AppleV8PlanHostFailure.invalidHashExchange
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
}

private struct AppleV8PlanOracle: Decodable {
    let semantic_configuration_utf8: String
    let semantic_batch_utf8: String
    let request_id: String
    let folder: String
    let expected_plan_sha256: String
    let expected_plan_utf8: String

    func request(folder override: String? = nil) throws -> String {
        let input = ["config": semantic_configuration_utf8, "batch": semantic_batch_utf8,
                     "requestId": request_id, "folder": override ?? folder]
        return String(decoding: try JSONEncoder().encode(input), as: UTF8.self)
    }
}

private struct AppleV8PlanBody: Decodable {
    struct Item: Decodable {
        let content_base64: String
        let byte_count: Int
        let sha256: String
    }

    let items: [Item]
    let total_byte_count: Int
}

@Test func packagedAppleV8StepsJsonPlanMatchesExactRustPlanWithNativeSha256() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
    let oracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: fixture)
    let request = try oracle.request()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let first = try AppleV8PlanTestHost(script: script)
    let second = try AppleV8PlanTestHost(script: script)

    for host in [first, second] {
        let result = try host.execute(request)
        #expect(result.plan == expected)
        #expect(result.plan.count == 953)
        #expect(sha256Hex(result.plan) == oracle.expected_plan_sha256)

        let plan = try JSONDecoder().decode(AppleV8PlanBody.self, from: result.plan)
        try #require(plan.items.count == 1)
        let item = try #require(plan.items.first)
        let body = try #require(Data(base64Encoded: item.content_base64))
        #expect(body.count == 358)
        #expect(body.count == item.byte_count)
        #expect(body.count == plan.total_byte_count)
        #expect(sha256Hex(body) == item.sha256)
        #expect(result.hashedInputs.count == 2)
        #expect(result.hashedInputs.first == body)
    }

    #expect(throws: AppleV8PlanHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 2_049))
    }
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute("{") }
    let unsupported = try oracle.request(folder: "../Health")
    #expect(throws: AppleV8PlanHostFailure.promiseRejected) { try first.execute(unsupported) }
    #expect(try first.execute(request).plan == expected)
}
