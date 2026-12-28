import Foundation
import HealthMdConnectionCore
import MultipeerConnectivity
import XCTest
@testable import HealthMd

/// Exercises the nearby handshake gate in SyncService without a live MCSession.
@MainActor
final class NearbyPeerAuthenticationTests: XCTestCase {
    private let secret = Data(repeating: 9, count: ManualIPSyncSecurity.reconnectSecretByteCount)
    private let remoteID = UUID()
    private let peer = MCPeerID(displayName: "Peer")

    private var remoteRole: NearbyPeerAuthentication.Role {
        #if os(iOS)
        return .mac
        #else
        return .iphone
        #endif
    }

    private func makeService(paired: Bool = true, secret: Data? = nil) -> (SyncService, Frames) {
        let service = LifecycleHarness.retain(SyncService())
        let frames = Frames()
        service.testNearbyAuthenticationFrameSink = { frames.sent.append($0) }
        var state = ManualIPTrustState(ownerInstallationID: service.installationID)
        if paired {
            let key = secret ?? self.secret
            #if os(iOS)
            state.trustedMac = ManualIPTrustedMac(installationID: remoteID, displayName: "Mac", host: "h", port: 1,
                                                  reconnectSecret: key, pairedAt: Date())
            #else
            state.saveTrustedClient(ManualIPTrustedClient(installationID: remoteID, displayName: "Phone",
                                                          reconnectSecret: key, pairedAt: Date(), lastConnectedAt: Date()))
            #endif
        }
        service.testSetNearbyTrust(state)
        return (service, frames)
    }

    final class Frames { var sent: [Data] = [] }

    private func localNonce(_ frames: Frames) throws -> Data {
        guard case .hello(_, let nonce)? = NearbyPeerAuthentication.parse(try XCTUnwrap(frames.sent.first)) else {
            throw XCTSkip("no hello sent")
        }
        return nonce
    }

    private func authenticate(_ service: SyncService, _ frames: Frames, claiming id: UUID? = nil, key: Data? = nil) throws {
        service.testBeginNearbyAuthentication(with: peer)
        let nonce = try localNonce(frames)
        let remoteNonce = Data(repeating: 4, count: 32)
        let claimed = id ?? remoteID
        service.testReceiveMultipeerData(NearbyPeerAuthentication.helloFrame(installationID: claimed, nonce: remoteNonce), from: peer)
        service.testReceiveMultipeerData(NearbyPeerAuthentication.proofFrame(NearbyPeerAuthentication.proof(
            secret: key ?? secret, senderRole: remoteRole, senderInstallationID: claimed, senderNonce: remoteNonce,
            receiverInstallationID: service.installationID, receiverNonce: nonce
        )), from: peer)
    }

    private func sensitiveRequests() throws -> [Data] {
        let encoder = JSONEncoder()
        return [try encoder.encode(SyncMessage.requestAllData), try encoder.encode(SyncMessage.requestData(dates: [Date()]))]
    }

    func testUnauthenticatedPeerRequestsAreDroppedAndNothingIsSent() throws {
        let (service, frames) = makeService()
        var received: [SyncMessage] = []
        var sent: [SyncMessage] = []
        service.onMessageReceived = { received.append($0) }
        service.testMessageSendObserver = { sent.append($0) }
        for data in try sensitiveRequests() { service.testReceiveMultipeerData(data, from: peer) }
        XCTAssertTrue(received.isEmpty)
        XCTAssertTrue(sent.isEmpty)
        XCTAssertTrue(frames.sent.isEmpty)
        XCTAssertNil(service.testAuthenticatedMultipeerPeerID)
    }

    func testRequestsAreDroppedWhileHandshakeIsPending() throws {
        let (service, _) = makeService()
        var received: [SyncMessage] = []
        service.onMessageReceived = { received.append($0) }
        service.testBeginNearbyAuthentication(with: peer)
        for data in try sensitiveRequests() { service.testReceiveMultipeerData(data, from: peer) }
        XCTAssertTrue(received.isEmpty)
    }

    func testUnpairedDeviceNeverStartsHandshake() {
        let (service, frames) = makeService(paired: false)
        service.testBeginNearbyAuthentication(with: peer)
        XCTAssertTrue(frames.sent.isEmpty)
        XCTAssertFalse(service.testNearbyAuthenticationPending)
    }

    func testPairedPeerAuthenticatesAndThenSyncs() throws {
        let (service, frames) = makeService()
        var received: [SyncMessage] = []
        service.onMessageReceived = { received.append($0) }
        try authenticate(service, frames)
        XCTAssertTrue(service.testAuthenticatedMultipeerPeerID?.isEqual(peer) == true)
        service.testReceiveMultipeerData(try JSONEncoder().encode(SyncMessage.requestAllData), from: peer)
        XCTAssertEqual(received.count, 1)
    }

    func testPeerReusingPairedInstallationIDWithWrongKeyIsRejected() throws {
        let (service, frames) = makeService()
        var received: [SyncMessage] = []
        service.onMessageReceived = { received.append($0) }
        try authenticate(service, frames, key: Data(repeating: 1, count: 32))
        XCTAssertNil(service.testAuthenticatedMultipeerPeerID)
        service.testReceiveMultipeerData(try JSONEncoder().encode(SyncMessage.requestAllData), from: peer)
        XCTAssertTrue(received.isEmpty)
    }

    func testUnknownInstallationIDIsRejected() throws {
        let (service, frames) = makeService()
        try authenticate(service, frames, claiming: UUID())
        XCTAssertNil(service.testAuthenticatedMultipeerPeerID)
        XCTAssertFalse(service.testNearbyAuthenticationPending)
    }
}
