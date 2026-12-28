import CryptoKit
import Foundation

/// Application-layer mutual authentication for the nearby (Multipeer) transport.
///
/// MultipeerConnectivity encryption protects against passive observers but does
/// not identify the peer, and display names and announced installation IDs are
/// attacker-controlled. Both devices therefore prove possession of the random
/// reconnect secret issued during Manual IP pairing before any other message is
/// handled. Each proof binds the sender's role, both installation IDs, and both
/// fresh nonces, so proofs cannot be replayed or reflected.
public enum NearbyPeerAuthentication {
    public enum Role: String, Sendable {
        case iphone
        case mac

        public var opposite: Role { self == .iphone ? .mac : .iphone }
    }

    public enum Frame: Equatable, Sendable {
        case hello(installationID: UUID, nonce: Data)
        case proof(Data)
    }

    public static let nonceByteCount = 32
    public static let proofByteCount = 32
    public static let handshakeTimeout: TimeInterval = 8

    private static let magic = Data("HMNA1".utf8)
    private static let domain = Data("HealthMd.Nearby.PeerProof.v1".utf8)

    public static func isAuthenticationFrame(_ data: Data) -> Bool {
        data.starts(with: magic)
    }

    public static func helloFrame(installationID: UUID, nonce: Data) -> Data {
        var frame = magic
        frame.append(1)
        frame.append(Data(installationID.uuidString.lowercased().utf8))
        frame.append(nonce)
        return frame
    }

    public static func proofFrame(_ proof: Data) -> Data {
        var frame = magic
        frame.append(2)
        frame.append(proof)
        return frame
    }

    /// Returns nil for malformed frames (including unknown versions/types).
    public static func parse(_ data: Data) -> Frame? {
        guard isAuthenticationFrame(data), data.count > magic.count else { return nil }
        let body = Data(data.dropFirst(magic.count))
        switch body[body.startIndex] {
        case 1:
            let payload = body.dropFirst()
            guard payload.count == 36 + nonceByteCount,
                  let idString = String(data: payload.prefix(36), encoding: .utf8),
                  let id = UUID(uuidString: idString) else { return nil }
            return .hello(installationID: id, nonce: Data(payload.dropFirst(36)))
        case 2:
            let payload = body.dropFirst()
            guard payload.count == proofByteCount else { return nil }
            return .proof(Data(payload))
        default:
            return nil
        }
    }

    public static func proof(
        secret: Data,
        senderRole: Role,
        senderInstallationID: UUID,
        senderNonce: Data,
        receiverInstallationID: UUID,
        receiverNonce: Data
    ) -> Data {
        var payload = domain
        func append(_ field: Data) {
            var length = UInt32(field.count).bigEndian
            payload.append(Data(bytes: &length, count: 4))
            payload.append(field)
        }
        append(Data(senderRole.rawValue.utf8))
        append(Data(senderInstallationID.uuidString.lowercased().utf8))
        append(senderNonce)
        append(Data(receiverInstallationID.uuidString.lowercased().utf8))
        append(receiverNonce)
        return Data(HMAC<SHA256>.authenticationCode(for: payload, using: SymmetricKey(data: secret)))
    }

    public static func proofIsValid(
        _ candidate: Data,
        secret: Data,
        senderRole: Role,
        senderInstallationID: UUID,
        senderNonce: Data,
        receiverInstallationID: UUID,
        receiverNonce: Data
    ) -> Bool {
        ManualIPSyncSecurity.timingSafeCompare(
            candidate,
            proof(
                secret: secret,
                senderRole: senderRole,
                senderInstallationID: senderInstallationID,
                senderNonce: senderNonce,
                receiverInstallationID: receiverInstallationID,
                receiverNonce: receiverNonce
            )
        )
    }
}
