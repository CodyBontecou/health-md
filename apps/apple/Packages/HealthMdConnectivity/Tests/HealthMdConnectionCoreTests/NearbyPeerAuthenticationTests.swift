import Foundation
import XCTest
@testable import HealthMdConnectionCore

final class NearbyPeerAuthenticationTests: XCTestCase {
    private let secret = Data(repeating: 7, count: 32)
    private let phone = UUID()
    private let mac = UUID()
    private let phoneNonce = Data(repeating: 1, count: 32)
    private let macNonce = Data(repeating: 2, count: 32)

    private func phoneProof(secret: Data? = nil, role: NearbyPeerAuthentication.Role = .iphone) -> Data {
        NearbyPeerAuthentication.proof(
            secret: secret ?? self.secret, senderRole: role,
            senderInstallationID: phone, senderNonce: phoneNonce,
            receiverInstallationID: mac, receiverNonce: macNonce
        )
    }

    func testHelloAndProofFramesRoundTrip() {
        let hello = NearbyPeerAuthentication.helloFrame(installationID: phone, nonce: phoneNonce)
        XCTAssertEqual(NearbyPeerAuthentication.parse(hello), .hello(installationID: phone, nonce: phoneNonce))
        let proof = phoneProof()
        XCTAssertEqual(NearbyPeerAuthentication.parse(NearbyPeerAuthentication.proofFrame(proof)), .proof(proof))
        XCTAssertNil(NearbyPeerAuthentication.parse(hello.dropLast()))
        XCTAssertFalse(NearbyPeerAuthentication.isAuthenticationFrame(Data("{\"requestAllData\":{}}".utf8)))
    }

    func testProofRequiresSecretRoleAndBothNonces() {
        func valid(_ candidate: Data, secret: Data? = nil, role: NearbyPeerAuthentication.Role = .iphone,
                   receiverNonce: Data? = nil, sender: UUID? = nil) -> Bool {
            NearbyPeerAuthentication.proofIsValid(
                candidate, secret: secret ?? self.secret, senderRole: role,
                senderInstallationID: sender ?? phone, senderNonce: phoneNonce,
                receiverInstallationID: mac, receiverNonce: receiverNonce ?? macNonce
            )
        }
        XCTAssertTrue(valid(phoneProof()))
        XCTAssertFalse(valid(phoneProof(secret: Data(repeating: 8, count: 32))))
        XCTAssertFalse(valid(phoneProof(role: .mac)))
        XCTAssertFalse(valid(phoneProof(), receiverNonce: Data(repeating: 3, count: 32)))
        XCTAssertFalse(valid(phoneProof(), sender: UUID()))
    }
}
