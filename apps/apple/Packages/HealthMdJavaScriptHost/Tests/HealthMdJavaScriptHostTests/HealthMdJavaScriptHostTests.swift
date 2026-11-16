import Foundation
import CryptoKit
import Testing
@testable import HealthMdJavaScriptHost

private func failureBundle() throws -> URL {
    try #require(Bundle.module.url(forResource: "host-failures", withExtension: "js", subdirectory: "Fixtures"))
}

private struct RegistryCorpus: Decodable {
    struct Case: Decodable {
        let request_utf8: String
        let response_sha256: String
        let response_length: Int
    }
    let cases: [Case]
}

@Test func packagedRegistryOperationMatchesEveryRustOracleDigestAndLength() throws {
    let corpusURL = try #require(Bundle.module.url(forResource: "registry-oracle-v1", withExtension: "json", subdirectory: "Fixtures"))
    let corpus = try JSONDecoder().decode(RegistryCorpus.self, from: Data(contentsOf: corpusURL))
    #expect(corpus.cases.count == 150)
    let host = try HealthMdJavaScriptHost()
    defer { host.dispose() }
    for (index, vector) in corpus.cases.enumerated() {
        let result = try host.evaluateRegistryRequest(vector.request_utf8)
        let bytes = Data(result.utf8)
        #expect(bytes.count == vector.response_length, "registry oracle length mismatch at case \(index)")
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        #expect(digest == vector.response_sha256, "registry oracle digest mismatch at case \(index)")
    }
    // The production operation must fail malformed input inside the JS contract,
    // rather than throwing or leaking parser details through the native host.
    #expect(try host.evaluateRegistryRequest("{") == "{\"ok\":false,\"error\":{\"code\":\"invalid_request\",\"message\":\"registry request is invalid\"}}")
}

@Test func preservesExactStringBytesAndProvidesNoNativeAuthority() throws {
    let host = try HealthMdJavaScriptHost(bundleURL: failureBundle())
    defer { host.dispose() }
    let request = "{\"large_integer\":9007199254740993,\"nanos\":123456789,\"unicode\":\"é😀\"}\n"
    #expect(try host.evaluateRegistryRequest(request) == request)
    #expect(try host.evaluateRegistryRequest("native-authority") == "[\"undefined\",\"undefined\",\"undefined\"]")
}

@Test func rejectsOversizeRequestsByUTF8Bytes() throws {
    let host = try HealthMdJavaScriptHost(bundleURL: failureBundle())
    defer { host.dispose() }
    #expect(try host.evaluateRegistryRequest(String(repeating: "x", count: 1_024)).utf8.count == 1_024)
    #expect(throws: HealthMdJavaScriptHostError.requestTooLarge) {
        try host.evaluateRegistryRequest(String(repeating: "x", count: 1_025))
    }
    #expect(throws: HealthMdJavaScriptHostError.requestTooLarge) {
        try host.evaluateRegistryRequest(String(repeating: "é", count: 513))
    }
}

@Test func sanitizesExecutionAndResultFailuresAndRecovers() throws {
    let host = try HealthMdJavaScriptHost(bundleURL: failureBundle())
    defer { host.dispose() }
    #expect(throws: HealthMdJavaScriptHostError.executionFailed) {
        try host.evaluateRegistryRequest("throw")
    }
    #expect(throws: HealthMdJavaScriptHostError.invalidResult) {
        try host.evaluateRegistryRequest("nonstring")
    }
    #expect(throws: HealthMdJavaScriptHostError.resultTooLarge) {
        try host.evaluateRegistryRequest("oversize")
    }
    #expect(throws: HealthMdJavaScriptHostError.resultTooLarge) {
        try host.evaluateRegistryRequest("unicode-oversize")
    }
    #expect(try host.evaluateRegistryRequest("recovered") == "recovered")
}

@Test func disposalIsIdempotentAndRejectsFurtherRequests() throws {
    let host = try HealthMdJavaScriptHost(bundleURL: failureBundle())
    host.dispose()
    host.dispose()
    #expect(throws: HealthMdJavaScriptHostError.disposed) {
        try host.evaluateRegistryRequest("{}")
    }
}

@Test func serializesConcurrentRequests() async throws {
    let host = try HealthMdJavaScriptHost(bundleURL: failureBundle())
    defer { host.dispose() }
    try await withThrowingTaskGroup(of: Void.self) { group in
        for index in 0..<64 {
            group.addTask { () throws -> Void in
                let request = "{\"request\":\(index)}"
                #expect(try host.evaluateRegistryRequest(request) == request)
            }
        }
        try await group.waitForAll()
    }
}

@Test func missingAndNonFileBundlesFailClosed() {
    #expect(throws: HealthMdJavaScriptHostError.bundleUnavailable) {
        try HealthMdJavaScriptHost(bundleURL: URL(fileURLWithPath: "/nonexistent-healthmd-test-bundle.js"))
    }
    #expect(throws: HealthMdJavaScriptHostError.bundleUnavailable) {
        try HealthMdJavaScriptHost(bundleURL: URL(string: "https://example.invalid/registry.js")!)
    }
}

@Test(arguments: ["throw new Error('private');", "var other = {};", "var HealthMdRegistryHost = {};", "var HealthMdRegistryHost = {execute: 1};"])
func rejectsInvalidBundleWithoutExposingDetails(script: String) throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let bundle = directory.appendingPathComponent("invalid.js")
    try Data(script.utf8).write(to: bundle)
    #expect(throws: HealthMdJavaScriptHostError.initializationFailed) {
        try HealthMdJavaScriptHost(bundleURL: bundle)
    }
}

@Test func rejectsOversizeAndInvalidUTF8Bundles() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let bundle = directory.appendingPathComponent("invalid.js")
    try Data(repeating: 32, count: HealthMdJavaScriptHost.maximumBundleBytes + 1).write(to: bundle)
    #expect(throws: HealthMdJavaScriptHostError.bundleTooLarge) {
        try HealthMdJavaScriptHost(bundleURL: bundle)
    }
    try Data([0xff]).write(to: bundle)
    #expect(throws: HealthMdJavaScriptHostError.initializationFailed) {
        try HealthMdJavaScriptHost(bundleURL: bundle)
    }
}
