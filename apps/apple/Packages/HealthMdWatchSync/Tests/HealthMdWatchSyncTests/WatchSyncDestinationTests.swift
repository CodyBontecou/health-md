import XCTest
@testable import HealthMdWatchSync

final class WatchSyncDestinationTests: XCTestCase {
    func testEndpointRulesMatchIPhone() {
        XCTAssertNil(WatchSyncDestination.endpointProblem(for: "https://api.example.invalid/ingest"))
        XCTAssertNil(WatchSyncDestination.endpointProblem(for: "http://192.168.1.20:8080/ingest"))
        XCTAssertNil(WatchSyncDestination.endpointProblem(for: "http://mac-mini:8080/ingest"))
        XCTAssertNil(WatchSyncDestination.endpointProblem(for: "http://receiver.local/ingest"))
        XCTAssertEqual(WatchSyncDestination.endpointProblem(for: "http://api.example.invalid/ingest"), .cleartextToInternetHost)
        XCTAssertEqual(WatchSyncDestination.endpointProblem(for: "ftp://api.example.invalid"), .invalid)
        XCTAssertEqual(WatchSyncDestination.endpointProblem(for: ""), .invalid)
        XCTAssertEqual(WatchSyncDestination.endpointProblem(for: "not a url"), .invalid)
    }

    func testTokenNormalizationMatchesIPhone() {
        XCTAssertNil(WatchSyncDestination.authorizationHeaderValue(fromToken: "  "))
        XCTAssertEqual(WatchSyncDestination.authorizationHeaderValue(fromToken: " abc "), "Bearer abc")
        XCTAssertEqual(WatchSyncDestination.authorizationHeaderValue(fromToken: "Bearer abc"), "Bearer abc")
        XCTAssertEqual(WatchSyncDestination.authorizationHeaderValue(fromToken: "Basic dXNlcjpwYXNz"), "Basic dXNlcjpwYXNz")
    }

    func testRedactedDescriptionDropsSecrets() throws {
        let destination = try XCTUnwrap(WatchSyncDestination(settings: .init(
            endpoint: "https://user:pass@api.example.invalid/ingest?key=secret#frag", token: ""
        )))
        XCTAssertEqual(destination.redactedDescription, "https://api.example.invalid/ingest")
        XCTAssertEqual(destination.displayName, "api.example.invalid")
        XCTAssertNil(destination.authorizationHeaderValue)
    }

    func testFingerprintBindsURLAndCredential() throws {
        let nonce = UUID()
        let a = try XCTUnwrap(WatchSyncDestination(settings: Synthetic.settings))
        let sameAgain = try XCTUnwrap(WatchSyncDestination(settings: Synthetic.settings))
        let otherToken = try XCTUnwrap(WatchSyncDestination(settings: .init(endpoint: Synthetic.settings.endpoint, token: "other")))
        let otherURL = try XCTUnwrap(WatchSyncDestination(settings: .init(endpoint: "https://other.example.invalid/x", token: Synthetic.settings.token)))
        XCTAssertEqual(a.fingerprint(nonce: nonce), sameAgain.fingerprint(nonce: nonce))
        XCTAssertNotEqual(a.fingerprint(nonce: nonce), otherToken.fingerprint(nonce: nonce))
        XCTAssertNotEqual(a.fingerprint(nonce: nonce), otherURL.fingerprint(nonce: nonce))
        XCTAssertNotEqual(a.fingerprint(nonce: nonce), a.fingerprint(nonce: UUID()))
    }

    func testTransferRoundTrip() {
        let message = WatchSyncDestinationTransfer.message(for: .set(Synthetic.settings))
        XCTAssertEqual(WatchSyncDestinationTransfer.request(from: message), .set(Synthetic.settings))
        XCTAssertEqual(
            WatchSyncDestinationTransfer.request(from: WatchSyncDestinationTransfer.message(for: .clear)),
            .clear
        )
        XCTAssertTrue(WatchSyncDestinationTransfer.isTransfer(message))
        XCTAssertFalse(WatchSyncDestinationTransfer.isTransfer(["other": 1]))
    }

    func testTransferRejectsUnusableEndpoint() {
        let message = WatchSyncDestinationTransfer.message(
            for: .set(.init(endpoint: "http://api.example.invalid/ingest", token: "t"))
        )
        XCTAssertNil(WatchSyncDestinationTransfer.request(from: message))
        XCTAssertNil(WatchSyncDestinationTransfer.request(from: [WatchSyncDestinationTransfer.kindKey: "unknown"]))
    }

    func testReplyRoundTrip() {
        let reply = WatchSyncDestinationTransfer.reply(.rejected, reason: "invalid")
        XCTAssertEqual(WatchSyncDestinationTransfer.replyStatus(from: reply), .rejected)
    }
}
