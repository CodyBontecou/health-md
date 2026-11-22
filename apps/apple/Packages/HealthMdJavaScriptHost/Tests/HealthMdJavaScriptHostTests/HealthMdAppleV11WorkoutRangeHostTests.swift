import CryptoKit
import Foundation
import Testing
@testable import HealthMdJavaScriptHost

private struct MaintainedWorkoutRangeCorpus: Decodable {
    struct Frame: Decodable {
        let id: String
        let request_utf8: String
        let request_bytes: Int
        let request_sha256: String
        let response_utf8: String
        let response_bytes: Int
        let response_sha256: String
        var request: Data { Data(request_utf8.utf8) }
        var response: Data { Data(response_utf8.utf8) }
    }
    let frames: [Frame]

    static func read() throws -> Self {
        let url = try #require(Bundle.module.url(
            forResource: "apple-v11-workout-range-semantics-host-oracle-v1",
            withExtension: "json", subdirectory: "Fixtures"
        ))
        let bytes = try Data(contentsOf: url)
        try #require(digest(bytes) == "a367acd69817345b4bf31ab9ea3b36f455febfa73950fb2cecfc701603c54c1a")
        let corpus = try JSONDecoder().decode(Self.self, from: bytes)
        try #require(corpus.frames.map(\.id) ==
            ["v3-hidden-minutes", "v3-visible-minutes", "v2-visible-minutes", "missing", "zero", "negative"])
        for item in corpus.frames {
            try #require(item.request.count == item.request_bytes && digest(item.request) == item.request_sha256)
            try #require(item.response.count == item.response_bytes && digest(item.response) == item.response_sha256)
        }
        return corpus
    }

    private static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

@Test func maintainedAppleV11WorkoutRangeMatchesExactNativeProjectionsAndRetries() throws {
    let corpus = try MaintainedWorkoutRangeCorpus.read()
    let first = try HealthMdAppleV11WorkoutRangeHost()
    let independent = try HealthMdAppleV11WorkoutRangeHost()
    defer {
        first.close()
        independent.close()
    }
    #expect(corpus.frames[0].response_bytes == 1_188)
    #expect(corpus.frames[1].response_bytes == 1_375)
    for host in [first, independent] {
        for positive in corpus.frames.prefix(2) {
            #expect(try host.project(positive.request) == positive.response)
        }
        let historical = corpus.frames[2]
        #expect(historical.response == Data(#"{"error":"unsupported_authority"}"#.utf8))
        #expect(throws: HealthMdAppleV11WorkoutRangeHostError.unsupportedAuthority) {
            try host.project(historical.request)
        }
        for malformed in corpus.frames.dropFirst(3) {
            #expect(malformed.response == Data(#"{"error":"invalid_semantic_batch"}"#.utf8))
            #expect(throws: HealthMdAppleV11WorkoutRangeHostError.invalidSemanticBatch) {
                try host.project(malformed.request)
            }
            #expect(try host.project(corpus.frames[0].request) == corpus.frames[0].response)
        }
    }
}

@Test func maintainedAppleV11WorkoutRangeRejectsInvalidFramingAndClosesIndependently() throws {
    let corpus = try MaintainedWorkoutRangeCorpus.read()
    let positive = corpus.frames[0]
    let host = try HealthMdAppleV11WorkoutRangeHost()
    let independent = try HealthMdAppleV11WorkoutRangeHost()
    defer {
        host.close()
        independent.close()
    }
    #expect(throws: HealthMdAppleV11WorkoutRangeHostError.requestTooLarge) {
        try host.project(Data(repeating: 0x61, count: 12_289))
    }
    #expect(throws: HealthMdAppleV11WorkoutRangeHostError.invalidRequest) {
        try host.project(Data([0xff]))
    }
    let duplicate = Data(#"{"batch":"","#.utf8) + Data(positive.request.dropFirst())
    for invalid in [Data("{".utf8), duplicate, Data([0xef, 0xbb, 0xbf]) + positive.request] {
        #expect(throws: HealthMdAppleV11WorkoutRangeHostError.requestRejected) { try host.project(invalid) }
    }
    #expect(try host.project(positive.request) == positive.response)
    host.close()
    host.close()
    #expect(throws: HealthMdAppleV11WorkoutRangeHostError.closed) { try host.project(positive.request) }
    #expect(try independent.project(positive.request) == positive.response)
}
