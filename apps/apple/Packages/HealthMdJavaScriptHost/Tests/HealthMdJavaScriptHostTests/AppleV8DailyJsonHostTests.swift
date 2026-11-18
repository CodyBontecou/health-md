import CryptoKit
import Foundation
import JavaScriptCore
import Testing

private enum AppleV8TestHostFailure: Error, Equatable {
    case invalidBundle
    case requestTooLarge
    case promiseRejected
    case pendingPromise
    case invalidResult
    case resultTooLarge
}

private struct AppleV8TestHost {
    static let maximumRequestBytes = 4_096
    static let maximumResultBytes = 4_096
    private let context: JSContext
    private let driver: JSValue

    init(script: String) throws {
        guard let context = JSContext() else {
            throw AppleV8TestHostFailure.invalidBundle
        }
        // This hook retains the exception for a sanitized failure. It is never
        // published as a callable JavaScript value.
        context.exceptionHandler = { context, exception in
            context?.exception = exception
        }
        context.evaluateScript(script)
        guard context.exception == nil,
              context.evaluateScript("""
              typeof globalThis.HealthMdAppleV8DailyJsonHost?.execute === "function" &&
              typeof globalThis.HealthMdRegistryHost === "undefined" &&
              typeof globalThis.fetch === "undefined" &&
              typeof globalThis.XMLHttpRequest === "undefined" &&
              typeof globalThis.require === "undefined" &&
              typeof globalThis.__healthmdRegistryComplete === "undefined"
              """)?.toBool() == true, context.exception == nil,
              let driver = context.evaluateScript(Self.promiseDriver),
              context.exception == nil else {
            throw AppleV8TestHostFailure.invalidBundle
        }
        self.context = context
        self.driver = driver
    }

    private static let promiseDriver = """
    ({
      begin(input, limit) {
        const session = { state: "pending" };
        const reply = globalThis.HealthMdAppleV8DailyJsonHost.execute(input);
        if (!(reply instanceof Promise)) {
          session.state = "invalid";
          return session;
        }
        reply.then(value => {
          if (typeof value !== "string") {
            session.state = "invalid";
          } else if (value.length > limit) {
            session.state = "too_large";
          } else {
            session.value = value;
            session.state = "fulfilled";
          }
        }, () => {
          session.state = "rejected";
        });
        return session;
      }
    })
    """

    func execute(_ input: String) throws -> Data {
        guard input.utf8.prefix(Self.maximumRequestBytes + 1).count <= Self.maximumRequestBytes else {
            throw AppleV8TestHostFailure.requestTooLarge
        }
        context.exception = nil
        defer { context.exception = nil }
        guard let session = driver.invokeMethod("begin", withArguments: [input, Self.maximumResultBytes]),
              context.exception == nil else {
            throw AppleV8TestHostFailure.invalidResult
        }

        // The bundled operation has no timer or other asynchronous capability.
        // Observe Swift-visible completion after bounded JavaScript API turns.
        for _ in 0..<8 {
            let state = session.objectForKeyedSubscript("state")?.toString()
            guard context.exception == nil else {
                throw AppleV8TestHostFailure.invalidResult
            }
            switch state {
            case "pending":
                context.evaluateScript("void 0")
            case "rejected":
                throw AppleV8TestHostFailure.promiseRejected
            case "too_large":
                throw AppleV8TestHostFailure.resultTooLarge
            case "fulfilled":
                guard let result = session.objectForKeyedSubscript("value"),
                      result.isString, let text = result.toString(), context.exception == nil else {
                    throw AppleV8TestHostFailure.invalidResult
                }
                // The driver has already bounded UTF-16 before bridging to Swift.
                guard text.utf8.prefix(Self.maximumResultBytes + 1).count <= Self.maximumResultBytes else {
                    throw AppleV8TestHostFailure.resultTooLarge
                }
                return Data(text.utf8)
            default:
                throw AppleV8TestHostFailure.invalidResult
            }
        }
        throw AppleV8TestHostFailure.pendingPromise
    }
}

private struct AppleV8Oracle: Decodable {
    struct Expected: Decodable {
        let byte_count: Int
        let sha256: String
        let content_base64: String
    }

    let request_bytes: Int
    let request_sha256: String
    let expected: Expected
}

private func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

@Test func packagedAppleV8DailyJsonPromiseMatchesFrozenNativeAndRustBytes() throws {
    let fixtureURL = try #require(Bundle.module.url(
        forResource: "apple-v8-daily-json-shadow-oracle-v1", withExtension: "json", subdirectory: "Fixtures"
    ))
    let scriptURL = try #require(Bundle.module.url(
        forResource: "apple-v8-daily-json-host", withExtension: "js", subdirectory: "Fixtures"
    ))
    let fixture = try Data(contentsOf: fixtureURL)
    try #require(digest(fixture) == "cb84d4acda340af867787fa93436fb29afae989705108a4b7100579dbb587ec3")
    let oracle = try JSONDecoder().decode(AppleV8Oracle.self, from: fixture)
    let fixtureText = try #require(String(data: fixture, encoding: .utf8))
    // The hash-pinned compact fixture preserves the original request member
    // order. Extract it losslessly without a Swift JSON round trip.
    let requestMarker = try #require(fixtureText.range(of: "\"request\":"))
    let expectedMarker = try #require(fixtureText.range(
        of: ",\"expected\":", range: requestMarker.upperBound..<fixtureText.endIndex
    ))
    let request = String(fixtureText[requestMarker.upperBound..<expectedMarker.lowerBound])
    #expect(request.utf8.count == oracle.request_bytes)
    #expect(digest(Data(request.utf8)) == oracle.request_sha256)
    let expected = try #require(Data(base64Encoded: oracle.expected.content_base64))

    let script = try String(contentsOf: scriptURL, encoding: .utf8)
    let first = try AppleV8TestHost(script: script)
    let second = try AppleV8TestHost(script: script)
    for host in [first, second] {
        let result = try host.execute(request)
        #expect(result == expected)
        #expect(result.count == oracle.expected.byte_count)
        #expect(digest(result) == oracle.expected.sha256)
    }

    #expect(throws: AppleV8TestHostFailure.promiseRejected) { try first.execute("{") }
    let unsupported = request.replacingOccurrences(of: "apple_health_data_v8", with: "apple_health_data_v11")
    try #require(unsupported != request)
    #expect(throws: AppleV8TestHostFailure.promiseRejected) { try first.execute(unsupported) }
    #expect(throws: AppleV8TestHostFailure.requestTooLarge) {
        try first.execute(String(repeating: "é", count: 2_049))
    }
    #expect(try first.execute(request) == expected)
}

@Test func appleV8TestHostBoundsPromiseResultByUTF8Bytes() throws {
    let host = try AppleV8TestHost(script: """
    globalThis.HealthMdAppleV8DailyJsonHost = {
      async execute(input) {
        return input === "wide" ? "é".repeat(2049)
          : "x".repeat(input === "long" ? 4097 : 4096);
      }
    };
    """)
    #expect(throws: AppleV8TestHostFailure.resultTooLarge) { try host.execute("wide") }
    #expect(throws: AppleV8TestHostFailure.resultTooLarge) { try host.execute("long") }
    #expect(try host.execute("boundary").count == 4_096)
}
