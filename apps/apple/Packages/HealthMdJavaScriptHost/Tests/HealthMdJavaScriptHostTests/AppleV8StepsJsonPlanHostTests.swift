import CryptoKit
import Foundation
import JavaScriptCore
import Testing
import HealthMdJavaScriptHost

private enum AppleV8PlanHostFailure: Error, Equatable {
    case invalidBundle
    case requestTooLarge
    case resultTooLarge
    case promiseRejected
    case pendingPromise
    case invalidResponse
    case invalidHashExchange
    case corruptHashRejected(exchange: Int)
}

private func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private enum AppleV8HashCustodyProbe {
    case corruptDigest(exchange: Int)
    case interleavedExecution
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
      }, error => {
        state.status = error?.message === "apple_daily_plan_request_rejected" ? "rejected" : "invalid";
      });
      return state;
    })
    """

    func execute(_ request: String, custody: AppleV8HashCustodyProbe? = nil) throws -> Result {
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
                if custody != nil, try takeHashRequest() != nil {
                    throw AppleV8PlanHostFailure.invalidHashExchange
                }
                if case .some(.interleavedExecution) = custody, hashedInputs.count == 1 {
                    try verifyCompetingRequestRejected(request)
                }
                let digest: String
                if case let .some(.corruptDigest(exchange)) = custody, hashedInputs.count == exchange {
                    // A plausible 64-hex digest plus LF must be rejected as an entire string.
                    digest = String(repeating: "a", count: 64) + "\n"
                } else {
                    digest = sha256Hex(input)
                }
                host.invokeMethod("finishHash", withArguments: [digest])
                guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
            case "rejected":
                guard try takeHashRequest() == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
                if case let .some(.corruptDigest(exchange)) = custody, hashedInputs.count == exchange {
                    throw AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)
                }
                guard hashedInputs.isEmpty else { throw AppleV8PlanHostFailure.invalidHashExchange }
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

    private func verifyCompetingRequestRejected(_ request: String) throws {
        // Enter while the first Promise holds one offered but unfinished hash.
        guard let competitor = begin.call(withArguments: [request, Self.maximumBytes]),
              context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
        for _ in 0..<8 {
            let status = competitor.objectForKeyedSubscript("status")?.toString()
            guard context.exception == nil else { throw AppleV8PlanHostFailure.invalidResponse }
            switch status {
            case "pending":
                context.evaluateScript("void 0")
            case "rejected":
                guard try takeHashRequest() == nil else { throw AppleV8PlanHostFailure.invalidHashExchange }
                return
            default:
                throw AppleV8PlanHostFailure.invalidHashExchange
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

private struct AppleV8IncumbentRegistryWitness: Decodable {
    struct Vector: Decodable {
        let request_utf8: String
        let response_length: Int
        let response_sha256: String
    }

    let cases: [Vector]
}

@Test func packagedAppleV8StepsJsonPlanFailsClosedOnHashCustodyFaults() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(sha256Hex(fixture) == "6c95b0e44087e1369f53a87c55673e482af21b68a687e49a57425be97bc72761")
    let oracle = try JSONDecoder().decode(AppleV8PlanOracle.self, from: fixture)
    let request = try oracle.request()
    let expected = Data(oracle.expected_plan_utf8.utf8)
    try #require(expected.count == 953)
    try #require(sha256Hex(expected) == "3444cc4f2a3f2ad4c6b7fdd22ee2ad75c8e64d3f7e425fc054aa1e1bd142c491")
    let expectedPlan = try JSONDecoder().decode(AppleV8PlanBody.self, from: expected)
    let expectedItem = try #require(expectedPlan.items.first)
    let expectedBody = try #require(Data(base64Encoded: expectedItem.content_base64))
    try #require(expectedBody.count == 358)
    try #require(sha256Hex(expectedBody) == "6e717f14acf8291a9f02a1ed8d458bd95e2dd6d27d1a36f60707c00be4cc468d")

    let registryURL = try #require(Bundle.module.url(
        forResource: "registry-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let registryFixture = try Data(contentsOf: registryURL)
    try #require(sha256Hex(registryFixture) == "9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217")
    let registryVectors = try JSONDecoder().decode(AppleV8IncumbentRegistryWitness.self, from: registryFixture)
    let registryVector = try #require(registryVectors.cases.first)
    let registry = try HealthMdJavaScriptHost()
    defer { registry.dispose() }
    let registryOutput = try registry.evaluateRegistryRequest(registryVector.request_utf8)
    #expect(registryOutput.utf8.count == registryVector.response_length)
    #expect(sha256Hex(Data(registryOutput.utf8)) == registryVector.response_sha256)
    #expect(HealthMdJavaScriptHost.maximumRequestBytes == 1_024)
    #expect(throws: HealthMdJavaScriptHostError.requestTooLarge) {
        try registry.evaluateRegistryRequest(String(repeating: "x", count: 1_025))
    }

    let currentURL = try #require(Bundle.module.url(
        forResource: "apple-v8-steps-json-plan-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    var bundles = [(currentURL, "dff26006b28f2686d4153ab532b0dbcb32847e5d46217d3cc93fee9cee9d7f80")]
    if let path = ProcessInfo.processInfo.environment["HEALTHMD_APPLE_V8_ARCHIVED_PLAN_TEST_ASSET"] {
        try #require(path.hasPrefix("/") && path.hasSuffix(
            "/HealthMdJavaScriptHost_HealthMdJavaScriptHostTests.bundle/Contents/Resources/Fixtures/apple-v8-steps-json-plan-host.js"
        ))
        bundles.append((URL(fileURLWithPath: path),
                        "9e589741828f68dd70bbab1299c700f0ec150670f3d02e6bd58074972dec8743"))
    }
    for (url, pin) in bundles {
        let source = try FileHandle(forReadingFrom: url)
        defer { try? source.close() }
        let boundedRead = try source.read(upToCount: 2_097_153)
        let scriptBytes = try #require(boundedRead)
        try #require(scriptBytes.count <= 2_097_152)
        try #require(sha256Hex(scriptBytes) == pin)
        let script = try #require(String(data: scriptBytes, encoding: .utf8))
        let host = try AppleV8PlanTestHost(script: script)
        for exchange in [1, 2] {
            #expect(throws: AppleV8PlanHostFailure.corruptHashRejected(exchange: exchange)) {
                try host.execute(request, custody: .corruptDigest(exchange: exchange))
            }
            #expect(try host.execute(request).plan == expected)
        }
        let overlapped = try host.execute(request, custody: .interleavedExecution)
        #expect(overlapped.plan == expected)
        #expect(overlapped.hashedInputs.count == 2)
        #expect(overlapped.hashedInputs.first == expectedBody)
    }

    #expect(try registry.evaluateRegistryRequest(registryVector.request_utf8) == registryOutput)
}
