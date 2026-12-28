import Foundation
import Combine
import CryptoKit
import HealthMdConnectionCore
import MultipeerConnectivity
import Network
import os.log
#if os(iOS)
import UIKit
#endif

// MARK: - Connection State

enum SyncConnectionState: String, Equatable {
    case disconnected = "Disconnected"
    case connecting = "Connecting…"
    case connected = "Connected"
}

enum SyncTransportKind: String, Equatable {
    case multipeer
    case manualIP
}

nonisolated private final class SyncInboundSequenceAllocator: @unchecked Sendable {
    private let lock = NSLock()
    private var nextSequence = 0

    func allocate() -> Int {
        lock.lock()
        defer { lock.unlock() }
        let sequence = nextSequence
        nextSequence += 1
        return sequence
    }
}

/// Local waiter identity prevents retired timeout/cancellation callbacks from
/// resolving a later request that happens to reuse the same public key.
@MainActor
private final class SyncReplyWaiter<Value> {
    let id: UUID
    private let continuation: CheckedContinuation<Value?, Never>
    init(id: UUID, continuation: CheckedContinuation<Value?, Never>) {
        self.id = id
        self.continuation = continuation
    }
    func resume(returning value: Value?) { continuation.resume(returning: value) }
    nonisolated deinit {}
}

// MARK: - Sync Service

extension Notification.Name {
    /// Posted by Settings: "Reset Mac connection and export state". Each app clears
    /// its pending/in-progress export and connection state; user settings are kept.
    static let resetMacConnectionState = Notification.Name("HealthMdResetMacConnectionState")
}

/// Manages Multipeer Connectivity for syncing health data between iOS and macOS.
///
/// - iOS: Advertises as a data source (MCNearbyServiceAdvertiser)
/// - macOS: Browses for iPhones (MCNearbyServiceBrowser)
/// - Both: Sends and receives `SyncMessage` via MCSession
@MainActor
final class SyncService: NSObject, ObservableObject {

    // MARK: - Constants

    static let serviceType = "healthmd-sync" // 1-15 chars, lowercase + hyphens
    nonisolated static let manualIPPort: UInt16 = 17_646
    nonisolated static let installationIDDefaultsKey = SyncInstallationIdentity.userDefaultsKey
    static let multipeerPeerIDDefaultsKey = "syncMultipeerPeerIDArchive"
    private static let nearbyDiscoverySettleNanoseconds: UInt64 = 350_000_000
    private static let nearbyInvitationTimeout: TimeInterval = 8
    private static let nearbyInvitationFallbackNanoseconds: UInt64 = 9_000_000_000

    /// Loads or creates the UUID that identifies this app installation across
    /// launches. Exposed with an injectable defaults store for protocol tests.
    nonisolated static func persistedInstallationID(
        in userDefaults: UserDefaults = .standard
    ) -> UUID {
        SyncInstallationIdentity.persisted(in: userDefaults)
    }

    /// MCPeerID raises an exception for names over 63 UTF-8 bytes (or empty),
    /// which crashed launch for long device names. Clips on character
    /// boundaries.
    static func clippedPeerDisplayName(_ name: String) -> String {
        var clipped = ""
        var bytes = 0
        for character in name {
            let size = String(character).utf8.count
            if bytes + size > 63 { break }
            clipped.append(character)
            bytes += size
        }
        return clipped.isEmpty ? "Health.md" : clipped
    }

    /// Keeps the Multipeer identity stable across launches. Creating a fresh
    /// MCPeerID after a force-quit can leave the old Bonjour record cached next
    /// to the new one, causing browsers to invite a dead endpoint first.
    static func persistedMultipeerPeerID(
        displayName: String,
        in userDefaults: UserDefaults = .standard
    ) -> MCPeerID {
        if let data = userDefaults.data(forKey: multipeerPeerIDDefaultsKey),
           let peerID = try? NSKeyedUnarchiver.unarchivedObject(
               ofClass: MCPeerID.self,
               from: data
           ) {
            return peerID
        }

        let peerID = MCPeerID(displayName: clippedPeerDisplayName(displayName))
        if let data = try? NSKeyedArchiver.archivedData(
            withRootObject: peerID,
            requiringSecureCoding: true
        ) {
            userDefaults.set(data, forKey: multipeerPeerIDDefaultsKey)
        }
        return peerID
    }

    // MARK: - Published State

    @Published var connectionState: SyncConnectionState = .disconnected {
        didSet {
            guard oldValue != connectionState else { return }
            let state: String
            switch connectionState {
            case .disconnected: state = "disconnected"
            case .connecting: state = "connecting"
            case .connected: state = "connected"
            }
            var fields: [DiagnosticField: DiagnosticValue] = [.state: .text(state)]
            if connectionState != .disconnected { fields[.transport] = .text(activeTransport == .manualIP ? "manual_ip" : "nearby") }
            DiagnosticRecorder.shared.record(.connectionChanged, fields: fields, unavailable: connectionState == .disconnected ? [.transport] : [])
        }
    }
    @Published var connectedPeerName: String?
    @Published var lastError: String?
    @Published private(set) var lastDisconnectWasUserInitiated = false
    @Published var discoveredPeers: [MCPeerID] = []
    @Published private(set) var activeTransport: SyncTransportKind = .multipeer

    #if os(macOS)
    @Published private(set) var manualIPServerEnabled: Bool = UserDefaults.standard.bool(forKey: "manualIPServerEnabled")
    @Published private(set) var manualIPServerListening: Bool = false
    @Published private(set) var manualIPPairingCode: String?
    @Published private(set) var manualIPPairingCodeExpiresAt: Date?
    @Published private(set) var manualIPAddresses: [ManualIPNetworkAddress] = []
    #endif

    #if os(iOS)
    @Published private(set) var manualIPLastHost: String = UserDefaults.standard.string(forKey: "manualIPLastHost") ?? ""
    @Published private(set) var hasSavedManualIPConnection = false
    @Published private(set) var savedManualIPMacName: String?
    #endif

    /// Stable identity for this local app installation.
    let installationID: UUID

    /// Capabilities sent by this service, including its stable installation identity.
    var localCapabilities: SyncPeerCapabilities {
        .current(installationID: installationID)
    }

    /// Latest v2 capabilities announced by the connected peer, if any.
    @Published var remoteCapabilities: SyncPeerCapabilities? {
        didSet {
            if remoteCapabilities != nil {
                DiagnosticRecorder.shared.record(.capabilitiesReceived, fields: [.ready: .boolean(canExportToConnectedMac)])
            }
        }
    }

    /// Latest macOS destination/readiness status announced to iOS.
    @Published var macDestinationStatus: MacDestinationStatus? {
        didSet {
            DiagnosticRecorder.shared.record(.destinationChanged, fields: [.ready: .boolean(canExportToConnectedMac)])
        }
    }

    /// Latest Mac export job response received by iOS.
    @Published private(set) var latestMacExportMessage: SyncMessage?

    /// Current Mac export-agent progress shown by the macOS destination UI.
    @Published var activeMacExportProgress: MacExportProgress?

    /// Most recent Mac export-agent result shown by the macOS destination UI.
    @Published var lastMacExportResult: MacExportResultPayload?

    /// Most recent Mac export-agent preflight/execution failure shown by the macOS destination UI.
    @Published var lastMacExportFailure: MacExportFailure?

    /// True when the connected peer has announced compatible v2 capabilities and
    /// the Mac destination is selected, accessible, and idle.
    var canExportToConnectedMac: Bool {
        guard connectionState == .connected else { return false }
        guard let remoteCapabilities,
              remoteCapabilities.platform == .macOS,
              remoteCapabilities.isCompatibleWithMacExportJobs else {
            return false
        }
        return macDestinationStatus?.canReceiveExports == true
    }

    /// User-facing reason the Mac export target is not currently available.
    var macExportReadinessMessage: String {
        guard connectionState == .connected else {
            return "Open Health.md on your Mac to connect"
        }
        guard let remoteCapabilities else {
            return "Waiting for Mac destination status"
        }
        guard remoteCapabilities.platform == .macOS,
              remoteCapabilities.isCompatibleWithMacExportJobs else {
            return "Update Health.md on Mac"
        }
        guard let macDestinationStatus else {
            return "Waiting for Mac destination status"
        }
        return macDestinationStatus.notReadyReason ?? "Ready to export to Mac"
    }

    func canExportToConnectedMac(requiring settings: AdvancedExportSettings) -> Bool {
        guard canExportToConnectedMac else { return false }
        return remoteCapabilities?.supportsRequestedMacExportFeatures(
            rollupSummariesEnabled: false,
            rangeV9SummaryEnabled: settings.generateRangeSummary && !settings.dailyNotesOnlyModeEnabled,
            summaryOnlyExportEnabled: settings.summaryOnlyModeEnabled,
            detailPolicy: settings.effectiveDetailPolicy,
            dailyNotesOnlyExportEnabled: settings.dailyNotesOnlyModeEnabled,
            dataDictionarySuppressionRequested: !settings.includeDataDictionary
                && !settings.dailyNotesOnlyModeEnabled
        ) == true
    }

    func macExportReadinessMessage(requiring settings: AdvancedExportSettings) -> String {
        let baseMessage = macExportReadinessMessage
        guard canExportToConnectedMac else { return baseMessage }
        guard remoteCapabilities?.supportsRequestedMacExportFeatures(
            rollupSummariesEnabled: false,
            rangeV9SummaryEnabled: settings.generateRangeSummary && !settings.dailyNotesOnlyModeEnabled,
            summaryOnlyExportEnabled: settings.summaryOnlyModeEnabled,
            detailPolicy: settings.effectiveDetailPolicy,
            dailyNotesOnlyExportEnabled: settings.dailyNotesOnlyModeEnabled,
            dataDictionarySuppressionRequested: !settings.includeDataDictionary
                && !settings.dailyNotesOnlyModeEnabled
        ) == true else {
            if !settings.includeDataDictionary && !settings.dailyNotesOnlyModeEnabled {
                return "Update Health.md on Mac to omit the data dictionary"
            }
            if settings.dailyNotesOnlyModeEnabled {
                return "Update Health.md on Mac to use Daily Notes Only"
            }
            if settings.summaryOnlyModeEnabled {
                return "Update Health.md on Mac to export summary-only roll-ups"
            }
            if settings.generateRangeSummary {
                return "Update Health.md on Mac to export range summaries"
            }
            let detailPolicy = settings.effectiveDetailPolicy
            if !detailPolicy.isLegacyRepresentable,
               remoteCapabilities?.supportsSplitExportDetailPolicy != true {
                return "Update Health.md on Mac to use this data detail setting"
            }
            if detailPolicy.hasDetailOverrides,
               remoteCapabilities?.supportsPerGroupExportDetail != true {
                return "Update Health.md on Mac to use this data detail setting"
            }
            if detailPolicy.requiresAppleV12PeerSupport,
               remoteCapabilities?.supportsAppleV12DetailExpansion != true {
                return "Update Health.md on Mac to use this data detail setting"
            }
            if detailPolicy.includesCanonicalArchive {
                return "Update Health.md on Mac to export Lossless Health Records"
            }
            return "Update Health.md on Mac"
        }
        return baseMessage
    }

    /// Whether a sync operation is actively in progress.
    /// Setting this keeps the device awake (iOS) and requests background execution time.
    @Published var isSyncing: Bool = false {
        didSet {
            guard oldValue != isSyncing else { return }
            if isSyncing {
                beginKeepAwake()
            } else {
                endKeepAwake()
            }
        }
    }

    // MARK: - Keep-Awake State

    /// Stable activity identity so sync and export assertions can overlap safely.
    private let idleTimerActivityID = UUID()

    #if os(iOS)
    /// Background task identifier so the sync can finish if the app is briefly backgrounded.
    private var backgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    #endif

    /// Reacquires execution assertions after foreground activation without
    /// requiring `isSyncing` to toggle off and back on.
    func reassertExecutionAssertionIfSyncing() {
        guard isSyncing else { return }
        beginKeepAwake()
    }

    // MARK: - Callback

    /// Called when a `SyncMessage` is received from the connected peer.
    var onMessageReceived: ((SyncMessage) -> Void)?
    /// Prevent an asynchronous owned context response from migrating to a
    /// different connection while capture/commit was suspended.
    var contextAutomationOutboundAdmission: ((SyncMessage) -> Bool)?

    #if DEBUG
    /// Unit-test observation only. Production operational logging must never
    /// inspect raw payload contents.
    var testMessageSendObserver: ((SyncMessage) -> Void)?
    /// Replaces only final enqueue I/O after native serialization and authority checks.
    var testReliablePayloadEnqueue: ((SyncMessage, Data) -> Bool)?
    var testReliableBinaryEnqueue: ((Data) -> Bool)?
    var testConnectedTransferSourceOpen: ((URL) -> Void)?
    var testConnectedTransferSourceRead: (() -> Void)?
    /// Transport-state seam only; never counts as cryptographic/device proof.
    /// Exercises production post-decryption routing, not handshake/device authentication.
    func testReceiveDecryptedContextMessage(_ data: Data) { handleReceivedData(data) }

    func testReceiveMultipeerData(_ data: Data, from peer: MCPeerID) {
        activeTransport = .multipeer
        handleReceivedData(data, fromPeer: peer)
    }
    func testSetNearbyTrust(_ state: ManualIPTrustState) { manualIPTrustState = state }
    func testBeginNearbyAuthentication(with peer: MCPeerID) { beginNearbyAuthentication(with: peer) }
    var testAuthenticatedMultipeerPeerID: MCPeerID? { authenticatedMultipeerPeerID }
    var testNearbyAuthenticationPending: Bool { nearbyAuthentication != nil }

    func testSetAuthenticatedContextPeer(_ id: UUID?) {
        verifiedManualInstallationID = id
        manualSessionKey = id.map { _ in SymmetricKey(size: .bits256) }
        manualConnectionHasPaired = id != nil
        activeTransport = .manualIP
        connectionState = .connected
    }
    #endif

    // MARK: - Private Properties

    private let logger = Logger(subsystem: "com.codybontecou.obsidianhealth", category: "SyncService")
    /// The persisted identity on iPhone. The Mac, which only browses, replaces it while idle; see
    /// `refreshNearbyIdentityIfIdle()`.
    private var myPeerID: MCPeerID
    private var session: MCSession
    private var advertiser: MCNearbyServiceAdvertiser?
    private var browser: MCNearbyServiceBrowser?
    /// Number of times the Mac replaced its nearby browser while browsing (diagnostics and tests).
    private(set) var nearbyBrowserGeneration = 0
    /// Number of times the Mac replaced its multipeer identity and session (diagnostics and tests).
    private(set) var nearbyIdentityGeneration = 0
    private var hasBrowsedForNearbyPeers = false
    private var connectedMultipeerPeerID: MCPeerID?

    // Nearby peer authentication. The Multipeer link is encrypted but anonymous, so no
    // message other than the handshake is handled until the peer proves it holds the
    // reconnect secret issued by Manual IP pairing.
    private struct NearbyAuthenticationAttempt {
        let peerID: MCPeerID
        let localNonce: Data
        var remoteInstallationID: UUID?
        var remoteNonce: Data?
        var secret: Data?
    }
    private var nearbyAuthentication: NearbyAuthenticationAttempt?
    private var nearbyAuthenticationTimeoutTask: Task<Void, Never>?
    private var authenticatedMultipeerPeerID: MCPeerID?
    private var verifiedNearbyInstallationID: UUID?
    #if DEBUG
    var testNearbyAuthenticationFrameSink: ((Data) -> Void)?
    #endif
    private var nearbyAttemptPlanner = NearbyPeerAttemptPlanner<MCPeerID>()
    private var nearbyAutomaticConnectionsEnabled = false
    private var nearbyRetryRound = 0
    private var nearbyAutoConnectTask: Task<Void, Never>?
    private var nearbyInvitationTimeoutTask: Task<Void, Never>?
    private var nearbyRetryTask: Task<Void, Never>?

    private var manualConnection: NWConnection?
    private var manualReceiveBuffer = Data()
    private var manualSessionKey: SymmetricKey?
    private var manualConnectionHasPaired = false
    /// Set only after v2 proof verification AND durable trust storage.
    /// Nearby encryption/hello fields are not installation authentication.
    private var verifiedManualInstallationID: UUID?

    var authenticatedContextPeerID: UUID? {
        guard activeTransport == .manualIP, manualConnectionHasPaired,
              manualSessionKey != nil, connectionState == .connected else { return nil }
        return verifiedManualInstallationID
    }

    var canUsePhoneContextAutomation: Bool {
        guard let verified = authenticatedContextPeerID,
              let remote = remoteCapabilities,
              remote.installationID == verified,
              remote.platform != localCapabilities.platform,
              remote.protocolVersion == SyncPeerCapabilities.currentProtocolVersion,
              remote.supportsPhoneContextAutomation,
              localCapabilities.supportsPhoneContextAutomation,
              remote.supportsRequestScopedContextAcquisition,
              remote.supportsIPhoneExportRequests,
              remote.supportsSizeBoundedConnectedTransfers,
              localCapabilities.supportsSizeBoundedConnectedTransfers,
              remote.supportsCanonicalHealthDataSelection,
              ConnectedCorpusTransferNegotiator.negotiateDurable(source: remote, destination: localCapabilities) != nil,
              (localCapabilities.negotiateConnectedCorpusTransfer(with: remote)?.protocolVersion ?? 0) >= 2 else { return false }
        return true
    }
    private let manualIPTrustStore = ManualIPTrustStore()
    private lazy var manualIPTrustState = manualIPTrustStore.loadState(ownerInstallationID: installationID)

    #if os(iOS)
    private enum ManualIPClientAuthentication {
        case pairingCode(String)
        case trustedMac(ManualIPTrustedMac)
    }

    private var manualClientPrivateKey: Curve25519.KeyAgreement.PrivateKey?
    private var manualClientNonce: Data?
    private var manualClientAuthentication: ManualIPClientAuthentication?
    private var manualClientHost: String?
    private var manualClientPort: UInt16?
    #endif

    #if os(macOS)
    private var manualListener: NWListener?
    private var manualServerPrivateKey: Curve25519.KeyAgreement.PrivateKey?
    private var manualPairingTimeoutTask: Task<Void, Never>?
    #endif

    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private nonisolated let inboundSequenceAllocator = SyncInboundSequenceAllocator()
    private var nextInboundSequence = 0
    private var pendingInboundMessages: [Int: (data: Data, peerID: MCPeerID)] = [:]
    private var connectionHeartbeatTask: Task<Void, Never>?

    private struct MacExportStreamAckWaiterKey: Hashable {
        let jobID: UUID
        let sequence: Int
    }

    private var macExportStreamAckContinuations: [MacExportStreamAckWaiterKey: CheckedContinuation<MacExportStreamChunkAck?, Never>] = [:]
    private var macExportStreamAckTimeoutTasks: [MacExportStreamAckWaiterKey: Task<Void, Never>] = [:]

    private struct ConnectedTransferAckWaiterKey: Hashable {
        let transferID: UUID
        let sequence: Int
    }

    private var connectedTransferAckContinuations: [ConnectedTransferAckWaiterKey: SyncReplyWaiter<ConnectedTransferAck>] = [:]
    private var connectedTransferAckTimeoutTasks: [ConnectedTransferAckWaiterKey: Task<Void, Never>] = [:]
    private var connectedTransferFinalAckContinuations: [UUID: SyncReplyWaiter<ConnectedTransferFinalAck>] = [:]
    private var connectedTransferFinalAckTimeoutTasks: [UUID: Task<Void, Never>] = [:]
    private var receivedConnectedTransferAborts: [UUID: ConnectedTransferAbort] = [:]

    private struct CorpusDispositionKey: Hashable {
        let sessionID: UUID
        let partitionIndex: Int
    }
    private var corpusDispositionContinuations: [CorpusDispositionKey: SyncReplyWaiter<ConnectedCorpusTransferDisposition>] = [:]
    private var corpusDispositionTimeoutTasks: [CorpusDispositionKey: Task<Void, Never>] = [:]
    private var corpusFinalAckContinuations: [UUID: SyncReplyWaiter<ConnectedCorpusTransferFinalAck>] = [:]
    private var corpusFinalAckTimeoutTasks: [UUID: Task<Void, Never>] = [:]
    private var corpusCancelAckContinuations: [UUID: SyncReplyWaiter<ConnectedCorpusTransferCancelAck>] = [:]
    private var corpusCancelAckTimeoutTasks: [UUID: Task<Void, Never>] = [:]

    // MARK: - Init

    override init() {
        #if os(iOS)
        let deviceName = UIDevice.current.name
        #elseif os(macOS)
        let deviceName = Host.current().localizedName ?? "Mac"
        #endif

        self.installationID = Self.persistedInstallationID()
        let persistedPeerID = Self.persistedMultipeerPeerID(displayName: deviceName)
        self.myPeerID = persistedPeerID
        self.session = MCSession(peer: persistedPeerID, securityIdentity: nil, encryptionPreference: .required)

        super.init()

        // MCSessionDelegate is nonisolated — assign via nonisolated helper
        session.delegate = self
        configureForUITestingIfNeeded()
        #if os(iOS)
        refreshSavedManualIPConnectionState()
        #endif
    }

    deinit {
        advertiser?.stopAdvertisingPeer()
        browser?.stopBrowsingForPeers()
        nearbyAutoConnectTask?.cancel()
        nearbyInvitationTimeoutTask?.cancel()
        nearbyRetryTask?.cancel()
        connectionHeartbeatTask?.cancel()
        manualConnection?.cancel()
        #if os(macOS)
        manualListener?.cancel()
        manualPairingTimeoutTask?.cancel()
        #endif
        session.disconnect()
    }

    // MARK: - iOS: Advertising

    /// Start advertising this device as a health data source (iOS).
    func startAdvertising() {
        guard advertiser == nil else { return }
        DiagnosticRecorder.shared.record(.advertisingStarted)
        logger.info("Starting advertiser")
        let adv = MCNearbyServiceAdvertiser(peer: myPeerID, discoveryInfo: nil, serviceType: Self.serviceType)
        adv.delegate = self
        adv.startAdvertisingPeer()
        self.advertiser = adv
    }

    /// Stop advertising.
    func stopAdvertising() {
        DiagnosticRecorder.shared.record(.advertisingStopped)
        logger.info("Stopping advertiser")
        advertiser?.stopAdvertisingPeer()
        advertiser = nil
    }

    // MARK: - macOS: Browsing

    /// Start browsing for nearby iPhones (macOS).
    func startBrowsing() {
        guard browser == nil else { return }
        DiagnosticRecorder.shared.record(.browsingStarted)
        logger.info("Starting browser")
        cancelNearbyConnectionTasks()
        nearbyAttemptPlanner.reset(clearDiscoveredPeers: true)
        nearbyAutomaticConnectionsEnabled = true
        nearbyRetryRound = 0
        discoveredPeers = []
        // Resume Receiving / Check Again: an earlier browser may have left an invitation behind.
        if hasBrowsedForNearbyPeers {
            refreshNearbyIdentityIfIdle()
        }
        hasBrowsedForNearbyPeers = true
        let br = MCNearbyServiceBrowser(peer: myPeerID, serviceType: Self.serviceType)
        br.delegate = self
        self.browser = br
        br.startBrowsingForPeers()
    }

    /// Stop browsing.
    func stopBrowsing() {
        DiagnosticRecorder.shared.record(.browsingStopped)
        logger.info("Stopping browser")
        nearbyAutomaticConnectionsEnabled = false
        cancelPendingNearbyInvitation()
        cancelNearbyConnectionTasks()
        nearbyAttemptPlanner.reset(clearDiscoveredPeers: true)
        browser?.stopBrowsingForPeers()
        browser = nil
        discoveredPeers = []
        if activeTransport == .multipeer, connectionState == .connecting {
            connectionState = .disconnected
            connectedPeerName = nil
        }
    }

    /// Invite a discovered peer to connect (macOS → iOS).
    func connectToPeer(_ peer: MCPeerID) {
        guard browser != nil else {
            recordLastError("Nearby receiver is not browsing")
            return
        }
        if nearbyAttemptPlanner.pendingPeer?.isEqual(peer) == true {
            return
        }
        cancelManualConnection(updatePublicState: false)
        activeTransport = .multipeer
        nearbyAutomaticConnectionsEnabled = true
        nearbyAutoConnectTask?.cancel()
        nearbyAutoConnectTask = nil
        nearbyRetryTask?.cancel()
        nearbyRetryTask = nil
        if let previous = nearbyAttemptPlanner.prioritize(peer),
           !previous.isEqual(peer) {
            session.cancelConnectPeer(previous)
        }
        beginNearbyInvitation(to: peer)
    }

    /// A display label that keeps same-named iPhones individually selectable.
    func nearbyPeerDisplayName(_ peer: MCPeerID) -> String {
        let matchingPeers = discoveredPeers.filter { $0.displayName == peer.displayName }
        guard matchingPeers.count > 1,
              let index = matchingPeers.firstIndex(where: { $0.isEqual(peer) }) else {
            return peer.displayName
        }
        return "\(peer.displayName) \(index + 1)"
    }

    private func handleNearbyPeerDiscovered(_ peer: MCPeerID) {
        DiagnosticRecorder.shared.record(.peerDiscovered, fields: DiagnosticRecorder.shared.peerFields(peer.displayName))
        logger.info("Discovered peer: \(peer.displayName)")
        let added = nearbyAttemptPlanner.discover(peer)
        discoveredPeers = nearbyAttemptPlanner.discoveredPeers
        guard added,
              nearbyAutomaticConnectionsEnabled,
              activeTransport != .manualIP,
              connectionState == .disconnected else { return }
        scheduleNearbyAutoConnect()
    }

    private func handleNearbyPeerLost(_ peer: MCPeerID) {
        DiagnosticRecorder.shared.record(.peerLost, fields: DiagnosticRecorder.shared.peerFields(peer.displayName))
        logger.info("Lost peer: \(peer.displayName)")
        let wasPending = nearbyAttemptPlanner.abandonPending(peer)
        _ = nearbyAttemptPlanner.lose(peer)
        discoveredPeers = nearbyAttemptPlanner.discoveredPeers
        guard wasPending else { return }

        session.cancelConnectPeer(peer)
        nearbyInvitationTimeoutTask?.cancel()
        nearbyInvitationTimeoutTask = nil
        if activeTransport == .multipeer, connectedMultipeerPeerID == nil {
            connectionState = .disconnected
            connectedPeerName = nil
        }
        recycleNearbyBrowser(reason: "peer lost during invitation")
    }

    private func scheduleNearbyAutoConnect() {
        nearbyAutoConnectTask?.cancel()
        nearbyRetryTask?.cancel()
        nearbyRetryTask = nil
        nearbyAutoConnectTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.nearbyDiscoverySettleNanoseconds)
            guard !Task.isCancelled, let self else { return }
            self.nearbyAutoConnectTask = nil
            self.attemptNextNearbyPeer()
        }
    }

    private func attemptNextNearbyPeer() {
        guard nearbyAutomaticConnectionsEnabled,
              browser != nil,
              activeTransport != .manualIP,
              connectionState != .connected,
              nearbyAttemptPlanner.pendingPeer == nil else { return }
        guard hasNearbyPairing else {
            recordLastError(Self.nearbyPairingRequiredMessage)
            return
        }
        guard let peer = nearbyAttemptPlanner.nextCandidate() else {
            scheduleNearbyRetry()
            return
        }
        beginNearbyInvitation(to: peer)
    }

    private func beginNearbyInvitation(to peer: MCPeerID) {
        guard nearbyAutomaticConnectionsEnabled,
              let browser,
              activeTransport != .manualIP,
              nearbyAttemptPlanner.pendingPeer?.isEqual(peer) == true else { return }

        DiagnosticRecorder.shared.record(.invitationSent, fields: DiagnosticRecorder.shared.peerFields(peer.displayName))
        logger.info("Inviting peer: \(peer.displayName)")
        cancelManualConnection(updatePublicState: false)
        activeTransport = .multipeer
        lastDisconnectWasUserInitiated = false
        connectionState = .connecting
        connectedPeerName = nil
        nearbyInvitationTimeoutTask?.cancel()
        browser.invitePeer(
            peer,
            to: session,
            withContext: nil,
            timeout: Self.nearbyInvitationTimeout
        )
        nearbyInvitationTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.nearbyInvitationFallbackNanoseconds)
            guard !Task.isCancelled, let self,
                  self.nearbyAttemptPlanner.pendingPeer?.isEqual(peer) == true else { return }
            var fields = DiagnosticRecorder.shared.peerFields(peer.displayName)
            fields[.durationMs] = .integer(Int64(Self.nearbyInvitationFallbackNanoseconds / 1_000_000))
            DiagnosticRecorder.shared.record(.invitationTimeout, fields: fields)
            self.logger.warning("Nearby invitation timed out for: \(peer.displayName)")
            self.session.cancelConnectPeer(peer)
            self.handleNearbyInvitationFailure(peer)
        }
    }

    private func handleNearbyInvitationFailure(_ peer: MCPeerID) {
        guard nearbyAttemptPlanner.pendingPeer?.isEqual(peer) == true else {
            logger.info("Ignoring delayed nearby failure for: \(peer.displayName)")
            return
        }

        nearbyInvitationTimeoutTask?.cancel()
        nearbyInvitationTimeoutTask = nil
        _ = nearbyAttemptPlanner.abandonPending(peer)
        guard nearbyAutomaticConnectionsEnabled,
              activeTransport != .manualIP,
              connectedMultipeerPeerID == nil else { return }

        connectionState = .disconnected
        connectedPeerName = nil
        recycleNearbyBrowser(reason: "unanswered invitation")
    }

    /// Replaces the Mac's browser (and, while idle, its multipeer identity and session) after an
    /// invitation went unanswered or the connected iPhone dropped. The new browser's discoveries
    /// drive the next invitation.
    ///
    /// An invitation sent while the iPhone was going away (Mac destination off, a paused
    /// receiver, a stale Bonjour record) is held by MultipeerConnectivity and, after the Mac has
    /// already timed it out, delivered when the iPhone advertises again, even through a new
    /// browser. The iPhone accepts it, the Mac aborts ("Received an invitation response ... but
    /// we never sent it an invitation"), and the iPhone then ignores further invitations from
    /// that Mac peer ID until an app is relaunched. A fresh peer ID is a peer the iPhone has
    /// no such state for, which is what a Mac relaunch used to provide.
    func recycleNearbyBrowser(reason: String) {
        guard let retired = browser else { return }
        retired.delegate = nil
        retired.stopBrowsingForPeers()
        nearbyAutoConnectTask?.cancel()
        nearbyAutoConnectTask = nil
        nearbyRetryTask?.cancel()
        nearbyRetryTask = nil
        nearbyAttemptPlanner.browserReplaced()
        discoveredPeers = []
        refreshNearbyIdentityIfIdle()
        let replacement = MCNearbyServiceBrowser(peer: myPeerID, serviceType: Self.serviceType)
        replacement.delegate = self
        browser = replacement
        nearbyBrowserGeneration += 1
        logger.info("Recycled nearby browser after \(reason, privacy: .public) (generation \(self.nearbyBrowserGeneration))")
        replacement.startBrowsingForPeers()
    }

    /// Gives the Mac a new `MCPeerID` (same display name) and a matching `MCSession` while no
    /// peer is connected. Mac only: the iPhone keeps its persisted, advertised identity.
    @discardableResult
    func refreshNearbyIdentityIfIdle() -> Bool {
        #if os(macOS)
        guard session.connectedPeers.isEmpty else { return false }
        let retired = session
        resetNearbyAuthentication()
        retired.delegate = nil
        retired.disconnect()
        let peer = MCPeerID(displayName: myPeerID.displayName)
        let replacement = MCSession(peer: peer, securityIdentity: nil, encryptionPreference: .required)
        replacement.delegate = self
        myPeerID = peer
        session = replacement
        nearbyIdentityGeneration += 1
        logger.info("Replaced nearby identity and session (generation \(self.nearbyIdentityGeneration))")
        return true
        #else
        return false
        #endif
    }

    private func scheduleNearbyRetry() {
        guard nearbyAutomaticConnectionsEnabled,
              browser != nil,
              activeTransport != .manualIP,
              connectedMultipeerPeerID == nil,
              nearbyAttemptPlanner.pendingPeer == nil,
              !nearbyAttemptPlanner.discoveredPeers.isEmpty,
              nearbyRetryTask == nil else { return }

        let delays: [UInt64] = [2, 5, 15, 30]
        let delay = delays[min(nearbyRetryRound, delays.count - 1)]
        nearbyRetryRound = min(nearbyRetryRound + 1, delays.count - 1)
        nearbyRetryTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: delay * 1_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.nearbyRetryTask = nil
            guard self.nearbyAutomaticConnectionsEnabled,
                  self.browser != nil,
                  self.activeTransport != .manualIP,
                  self.connectionState != .connected,
                  self.nearbyAttemptPlanner.pendingPeer == nil else { return }
            if let peer = self.nearbyAttemptPlanner.beginNewRound() {
                self.beginNearbyInvitation(to: peer)
            }
        }
    }

    private func cancelPendingNearbyInvitation() {
        if let peer = nearbyAttemptPlanner.cancelPending() {
            session.cancelConnectPeer(peer)
        }
        nearbyInvitationTimeoutTask?.cancel()
        nearbyInvitationTimeoutTask = nil
    }

    private func cancelNearbyConnectionTasks() {
        nearbyAutoConnectTask?.cancel()
        nearbyAutoConnectTask = nil
        nearbyInvitationTimeoutTask?.cancel()
        nearbyInvitationTimeoutTask = nil
        nearbyRetryTask?.cancel()
        nearbyRetryTask = nil
    }

    private func suspendNearbyConnectionsForManualTransport() {
        nearbyAutomaticConnectionsEnabled = false
        cancelPendingNearbyInvitation()
        cancelNearbyConnectionTasks()
    }

    private func resumeNearbyConnectionsAfterManualTransportIfNeeded() {
        guard browser != nil else { return }
        nearbyAutomaticConnectionsEnabled = true
        nearbyAttemptPlanner.reset(clearDiscoveredPeers: false)
        discoveredPeers = nearbyAttemptPlanner.discoveredPeers
        nearbyRetryRound = 0
        scheduleNearbyAutoConnect()
    }

    // MARK: - Disconnect

    func disconnect() {
        logger.info("Disconnecting session")
        lastDisconnectWasUserInitiated = true
        nearbyAutomaticConnectionsEnabled = false
        cancelPendingNearbyInvitation()
        cancelNearbyConnectionTasks()
        nearbyAttemptPlanner.reset(clearDiscoveredPeers: false)
        isSyncing = false
        resetNearbyAuthentication()
        session.disconnect()
        cancelManualConnection(updatePublicState: false)
        stopConnectionHeartbeat()
        activeTransport = .multipeer
        connectedMultipeerPeerID = nil
        connectionState = .disconnected
        connectedPeerName = nil
        remoteCapabilities = nil
        macDestinationStatus = nil
        latestMacExportMessage = nil
        activeMacExportProgress = nil
        lastMacExportResult = nil
        lastMacExportFailure = nil
        cancelAllMacExportStreamAckWaiters()
        cancelAllConnectedTransferWaiters()
        cancelAllConnectedCorpusWaiters()
    }

    func publishMacExportMessage(_ message: SyncMessage) {
        latestMacExportMessage = message
    }

    /// Send one Mac-export stream message and wait for the Mac's application-level
    /// acknowledgement before allowing the next stream step to proceed.
    ///
    /// Multipeer `sendResource` is asynchronous: it only queues the transfer. For
    /// streamed exports we must wait for `macExportStreamChunkAck`, otherwise the
    /// final `macExportStreamComplete` data message can outrun resource transfers.
    func sendMacExportStreamPayloadAndWaitForAck(
        _ message: SyncMessage,
        jobID: UUID,
        sequence: Int,
        timeoutSeconds: TimeInterval = 15,
        maximumAttempts: Int = 3
    ) async -> MacExportStreamChunkAck? {
        for _ in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled { return nil }
            if let acknowledgement = await sendMacExportStreamPayloadOnceAndWaitForAck(
                message,
                jobID: jobID,
                sequence: sequence,
                timeoutSeconds: timeoutSeconds
            ) {
                return acknowledgement
            }
        }
        return nil
    }

    private func sendMacExportStreamPayloadOnceAndWaitForAck(
        _ message: SyncMessage,
        jobID: UUID,
        sequence: Int,
        timeoutSeconds: TimeInterval
    ) async -> MacExportStreamChunkAck? {
        let key = MacExportStreamAckWaiterKey(jobID: jobID, sequence: sequence)
        return await withCheckedContinuation { continuation in
            resumeMacExportStreamAckWaiter(for: key, with: nil)

            macExportStreamAckContinuations[key] = continuation
            let timeoutNanoseconds = UInt64(max(timeoutSeconds, 0.001) * 1_000_000_000)
            macExportStreamAckTimeoutTasks[key] = Task { [weak self] in
                try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                await MainActor.run {
                    self?.resumeMacExportStreamAckWaiter(for: key, with: nil)
                }
            }

            guard sendLargePayload(message) else {
                resumeMacExportStreamAckWaiter(for: key, with: nil)
                return
            }
        }
    }

    @discardableResult
    func resolveMacExportStreamChunkAck(_ ack: MacExportStreamChunkAck) -> Bool {
        let key = MacExportStreamAckWaiterKey(jobID: ack.jobID, sequence: ack.sequence)
        guard macExportStreamAckContinuations[key] != nil else { return false }
        resumeMacExportStreamAckWaiter(for: key, with: ack)
        return true
    }

    func cancelMacExportStreamAckWaiters(jobID: UUID) {
        let keys = macExportStreamAckContinuations.keys.filter { $0.jobID == jobID }
        for key in keys {
            resumeMacExportStreamAckWaiter(for: key, with: nil)
        }
    }

    func cancelAllMacExportStreamAckWaiters() {
        let keys = Array(macExportStreamAckContinuations.keys)
        for key in keys {
            resumeMacExportStreamAckWaiter(for: key, with: nil)
        }
    }

    private func resumeMacExportStreamAckWaiter(
        for key: MacExportStreamAckWaiterKey,
        with ack: MacExportStreamChunkAck?
    ) {
        guard let continuation = macExportStreamAckContinuations.removeValue(forKey: key) else { return }
        macExportStreamAckTimeoutTasks.removeValue(forKey: key)?.cancel()
        continuation.resume(returning: ack)
    }

    private func withTransferSourceOwnership<Result>(_ file: ConnectedTransferPreparedFile,
        manifest: ConnectedTransferManifest, transferID: UUID, operation: () throws -> Result) throws -> Result {
        guard let receipt = ConnectedCorpusOperationReceipt.pinned.wrappedValue else { return try operation() }
        return try receipt.withOwnership {
            try receipt.validatePeer(source: installationID, destination: remoteCapabilities?.installationID)
            try receipt.validateTransfer(file, manifest: manifest, transferID: transferID)
            return try operation()
        }
    }

    private func transferPeerRemainsOwned() -> Bool {
        guard let receipt = ConnectedCorpusOperationReceipt.pinned.wrappedValue else { return true }
        return (try? receipt.withOwnership {
            try receipt.validatePeer(source: installationID, destination: remoteCapabilities?.installationID)
            return true
        }) == true
    }

    /// Sends a restricted temporary file as a stop-and-wait stream. Start, every
    /// chunk, and completion are retried a bounded number of times. The receiver
    /// validates and spools each chunk before its acknowledgement is accepted.
    func sendConnectedTransfer(
        _ preparedFile: ConnectedTransferPreparedFile,
        manifest: ConnectedTransferManifest,
        transferID requestedTransferID: UUID? = nil,
        protocolVersion: Int = ConnectedTransferStart.currentProtocolVersion,
        chunkBytes: Int = ConnectedTransferReceiver.maximumChunkBytes,
        acknowledgementTimeout: TimeInterval = 15,
        maximumAttempts: Int = 3,
        onValidatedProgress: ((_ acceptedChunks: Int, _ totalChunks: Int) -> Void)? = nil
    ) async -> ConnectedTransferSendResult {
        #if DEBUG
        let performanceTimer = ExportPerformanceTimer()
        defer {
            ExportPerformanceInstrumentation.completed(
                pipeline: "connected-transport",
                phase: "bounded-transfer",
                timer: performanceTimer,
                byteCount: preparedFile.totalBytes
            )
        }
        #endif
        let isCorpusPartition = protocolVersion == ConnectedTransferStart.corpusPartitionProtocolVersion
            && manifest.kind == .connectedCorpusPartitionV1
            && manifest.corpusPartition != nil
        let transferID = requestedTransferID ?? manifest.jobID
        let operationReceipt = ConnectedCorpusOperationReceipt.pinned.wrappedValue
        if let operationReceipt {
            do {
                try operationReceipt.withOwnership {
                    try operationReceipt.validatePeer(source: installationID, destination: remoteCapabilities?.installationID)
                    try operationReceipt.validateTransfer(preparedFile, manifest: manifest, transferID: transferID)
                }
            } catch {
                return .failure(ConnectedTransferAbort(transferID: transferID, jobID: manifest.jobID,
                    reason: transferPeerRemainsOwned() ? .applicationRejected : .disconnected,
                    message: "The durable operation or bound peer is unavailable."))
            }
        }
        receivedConnectedTransferAborts.removeValue(forKey: transferID)
        guard remoteCapabilities?.supportsSizeBoundedConnectedTransfers == true,
              !isCorpusPartition || remoteCapabilities?.supportsPartitionedConnectedExports == true else {
            return .failure(ConnectedTransferAbort(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .unsupported,
                message: "Connected peer does not support size-bounded transfers."
            ))
        }
        let maximumBytes = isCorpusPartition
            ? ConnectedTransferReceiver.maximumCorpusPartitionBytes
            : ConnectedTransferReceiver.maximumTotalBytes
        let corpusDescriptorMatchesFile = !isCorpusPartition || (
            manifest.corpusPartition?.byteCount == preparedFile.totalBytes
                && manifest.corpusPartition?.sha256 == preparedFile.sha256
        )
        guard corpusDescriptorMatchesFile,
              (isCorpusPartition || (protocolVersion == ConnectedTransferStart.currentProtocolVersion && transferID == manifest.jobID)),
              (!isCorpusPartition || transferID != manifest.jobID),
              chunkBytes > 0,
              chunkBytes <= ConnectedTransferReceiver.maximumChunkBytes,
              preparedFile.totalBytes >= 0,
              preparedFile.totalBytes <= maximumBytes else {
            return .failure(ConnectedTransferAbort(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .sizeLimit,
                message: "Transfer exceeds the negotiated size limits."
            ))
        }

        let totalChunks = preparedFile.totalBytes == 0
            ? 0
            : Int((preparedFile.totalBytes + Int64(chunkBytes) - 1) / Int64(chunkBytes))
        guard totalChunks <= ConnectedTransferReceiver.maximumChunkCount else {
            return .failure(ConnectedTransferAbort(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .sizeLimit,
                message: "Transfer requires too many chunks."
            ))
        }

        let start = ConnectedTransferStart(
            protocolVersion: protocolVersion,
            transferID: transferID,
            manifest: manifest,
            totalBytes: preparedFile.totalBytes,
            totalChunks: totalChunks,
            chunkBytes: chunkBytes,
            sha256: preparedFile.sha256
        )
        let startMessage = SyncMessage.connectedTransferStart(start)
        guard let startAck = await sendConnectedTransferMessageWithRetry(
            startMessage,
            transferID: transferID,
            sequence: 0,
            expectedSHA256: preparedFile.sha256,
            timeout: acknowledgementTimeout,
            maximumAttempts: maximumAttempts
        ), startAck.accepted else {
            if let abort = receivedConnectedTransferAborts.removeValue(forKey: transferID) {
                return .failure(abort)
            }
            let cancelled = Task.isCancelled
            return abortConnectedTransfer(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: cancelled ? .cancelled : .retriesExhausted,
                message: cancelled
                    ? "Connected transfer was cancelled."
                    : "Peer did not accept the transfer start after \(maximumAttempts) attempt(s)."
            )
        }
        if Task.isCancelled {
            return abortConnectedTransfer(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .cancelled,
                message: "Connected transfer was cancelled."
            )
        }
        let transportNegotiation: ConnectedTransferTransportNegotiation?
        if activeTransport == .multipeer,
           let connectedMultipeerPeerID,
           session.connectedPeers.contains(connectedMultipeerPeerID),
           let remoteCapabilities {
            transportNegotiation = localCapabilities.negotiateConnectedTransferTransport(
                with: remoteCapabilities
            )
        } else {
            transportNegotiation = nil
        }
        let maximumInFlightChunks = transportNegotiation?.maximumInFlightChunks ?? 1

        var inFlight: [Int: Task<ConnectedTransferAck?, Never>] = [:]
        inFlight.reserveCapacity(maximumInFlightChunks)

        func awaitAcknowledgement(
            from task: Task<ConnectedTransferAck?, Never>
        ) async -> ConnectedTransferAck? {
            await withTaskCancellationHandler {
                await task.value
            } onCancel: {
                task.cancel()
            }
        }

        func cancelInFlightTasks() async {
            let tasks = Array(inFlight.values)
            inFlight.removeAll(keepingCapacity: true)
            for task in tasks { task.cancel() }
            for task in tasks { _ = await task.value }
        }

        do {
            try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                onValidatedProgress?(0, totalChunks)
            }
            let handle = try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                #if DEBUG
                testConnectedTransferSourceOpen?(preparedFile.url)
                #endif
                return try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                    try ConnectedTransferFile.openReadHandle(preparedFile)
                }
            }
            defer { try? handle.close() }

            if totalChunks > 0 {
                for sequence in 1...totalChunks {
                    try Task.checkCancellation()
                    if inFlight.count >= maximumInFlightChunks,
                       let oldestSequence = inFlight.keys.min(),
                       let oldestTask = inFlight.removeValue(forKey: oldestSequence) {
                        let acknowledgement = await awaitAcknowledgement(from: oldestTask)
                        try Task.checkCancellation()
                        guard let acknowledgement, acknowledgement.accepted else {
                            await cancelInFlightTasks()
                            if let abort = receivedConnectedTransferAborts.removeValue(forKey: transferID) {
                                return .failure(abort)
                            }
                            return abortConnectedTransfer(
                                transferID: transferID,
                                jobID: manifest.jobID,
                                reason: .retriesExhausted,
                                message: "Peer did not accept transfer chunk \(oldestSequence) after \(maximumAttempts) attempt(s)."
                            )
                        }
                        try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                            onValidatedProgress?(oldestSequence, totalChunks)
                        }
                    }

                    guard let data = try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID, operation: {
                        #if DEBUG
                        testConnectedTransferSourceRead?()
                        #endif
                        return try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                            try handle.read(upToCount: chunkBytes)
                        }
                    }), !data.isEmpty else {
                        await cancelInFlightTasks()
                        return abortConnectedTransfer(
                            transferID: transferID,
                            jobID: manifest.jobID,
                            reason: .sizeLimit,
                            message: "Transfer source ended before its declared length."
                        )
                    }
                    let chunkHash = ConnectedTransferFile.sha256Hex(data)
                    let chunk = ConnectedTransferChunk(
                        transferID: transferID,
                        sequence: sequence,
                        data: data,
                        sha256: chunkHash
                    )

                    // Wait until this task has synchronously registered its ACK
                    // waiter and issued MCSession.send before creating the next
                    // task. ACK waits overlap, while reliable send order remains
                    // identical to byte-offset order.
                    var chunkTask: Task<ConnectedTransferAck?, Never>?
                    await withCheckedContinuation { sendStarted in
                        let task = Task { @MainActor in
                            await self.sendConnectedTransferChunkWithRetry(
                                chunk,
                                binaryFrameVersion: transportNegotiation?.binaryFrameVersion,
                                timeout: acknowledgementTimeout,
                                maximumAttempts: maximumAttempts,
                                onInitialSend: { sendStarted.resume() }
                            )
                        }
                        chunkTask = task
                    }
                    inFlight[sequence] = chunkTask
                }
            }

            for sequence in inFlight.keys.sorted() {
                guard let task = inFlight.removeValue(forKey: sequence) else { continue }
                let acknowledgement = await awaitAcknowledgement(from: task)
                try Task.checkCancellation()
                guard let acknowledgement, acknowledgement.accepted else {
                    await cancelInFlightTasks()
                    if let abort = receivedConnectedTransferAborts.removeValue(forKey: transferID) {
                        return .failure(abort)
                    }
                    return abortConnectedTransfer(
                        transferID: transferID,
                        jobID: manifest.jobID,
                        reason: .retriesExhausted,
                        message: "Peer did not accept transfer chunk \(sequence) after \(maximumAttempts) attempt(s)."
                    )
                }
                try withTransferSourceOwnership(preparedFile, manifest: manifest, transferID: transferID) {
                    onValidatedProgress?(sequence, totalChunks)
                }
            }
        } catch is CancellationError {
            await cancelInFlightTasks()
            return abortConnectedTransfer(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .cancelled,
                message: "Connected transfer was cancelled."
            )
        } catch {
            await cancelInFlightTasks()
            if !transferPeerRemainsOwned() {
                return .failure(ConnectedTransferAbort(transferID: transferID, jobID: manifest.jobID,
                    reason: .disconnected, message: "The bound durable peer is unavailable."))
            }
            return abortConnectedTransfer(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .applicationRejected,
                message: "Could not read the transfer source file."
            )
        }

        let complete = ConnectedTransferComplete(
            transferID: transferID,
            totalBytes: preparedFile.totalBytes,
            totalChunks: totalChunks,
            sha256: preparedFile.sha256
        )
        let finalAck = await sendConnectedTransferCompletionWithRetry(
            complete,
            timeout: acknowledgementTimeout,
            maximumAttempts: maximumAttempts
        )
        if Task.isCancelled {
            return abortConnectedTransfer(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .cancelled,
                message: "Connected transfer was cancelled."
            )
        }
        if let finalAck {
            receivedConnectedTransferAborts.removeValue(forKey: transferID)
            if finalAck.accepted, finalAck.sha256 == preparedFile.sha256 {
                return .success(finalAck)
            }
            return .failure(ConnectedTransferAbort(
                transferID: transferID,
                jobID: manifest.jobID,
                reason: .applicationRejected,
                message: finalAck.message ?? "Peer rejected the verified transfer."
            ))
        }
        if let abort = receivedConnectedTransferAborts.removeValue(forKey: transferID) {
            return .failure(abort)
        }
        return abortConnectedTransfer(
            transferID: transferID,
            jobID: manifest.jobID,
            reason: .retriesExhausted,
            message: "Peer did not finally accept the verified transfer after \(maximumAttempts) attempt(s)."
        )
    }

    @discardableResult
    func resolveConnectedTransferAck(_ acknowledgement: ConnectedTransferAck) -> Bool {
        let key = ConnectedTransferAckWaiterKey(
            transferID: acknowledgement.transferID,
            sequence: acknowledgement.sequence
        )
        guard connectedTransferAckContinuations[key] != nil else { return false }
        resumeConnectedTransferAckWaiter(for: key, with: acknowledgement)
        return true
    }

    @discardableResult
    func resolveConnectedTransferFinalAck(_ acknowledgement: ConnectedTransferFinalAck) -> Bool {
        guard let continuation = connectedTransferFinalAckContinuations.removeValue(forKey: acknowledgement.transferID) else {
            return false
        }
        connectedTransferFinalAckTimeoutTasks.removeValue(forKey: acknowledgement.transferID)?.cancel()
        continuation.resume(returning: acknowledgement)
        return true
    }

    func recordConnectedTransferAbort(_ abort: ConnectedTransferAbort) {
        receivedConnectedTransferAborts[abort.transferID] = abort
        cancelConnectedTransferWaiters(transferID: abort.transferID)
    }

    func cancelConnectedTransferWaiters(transferID: UUID) {
        let keys = connectedTransferAckContinuations.keys.filter { $0.transferID == transferID }
        for key in keys {
            resumeConnectedTransferAckWaiter(for: key, with: nil)
        }
        if let continuation = connectedTransferFinalAckContinuations.removeValue(forKey: transferID) {
            connectedTransferFinalAckTimeoutTasks.removeValue(forKey: transferID)?.cancel()
            continuation.resume(returning: nil)
        }
    }

    func cancelAllConnectedTransferWaiters() {
        receivedConnectedTransferAborts.removeAll()
        let keys = Array(connectedTransferAckContinuations.keys)
        for key in keys {
            resumeConnectedTransferAckWaiter(for: key, with: nil)
        }
        for transferID in Array(connectedTransferFinalAckContinuations.keys) {
            if let continuation = connectedTransferFinalAckContinuations.removeValue(forKey: transferID) {
                connectedTransferFinalAckTimeoutTasks.removeValue(forKey: transferID)?.cancel()
                continuation.resume(returning: nil)
            }
        }
    }

    func sendConnectedCorpusOpenAndWait(_ open: ConnectedCorpusTransferOpen,
        timeoutSeconds: TimeInterval = 20, maximumAttempts: Int = 3) async -> ConnectedCorpusTransferDisposition? {
        let key = CorpusDispositionKey(sessionID: open.session.sessionID, partitionIndex: open.partition.index)
        for _ in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled { return nil }
            let id = UUID()
            let result: ConnectedCorpusTransferDisposition? = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    do {
                        try withMessageOwnership(.connectedCorpusTransferOpen(open)) {
                            guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                            resumeCorpusDisposition(for: key, with: nil)
                            corpusDispositionContinuations[key] = SyncReplyWaiter(id: id, continuation: continuation)
                            corpusDispositionTimeoutTasks[key] = Task { [weak self] in
                                do { try await Task.sleep(nanoseconds: UInt64(max(timeoutSeconds, 0.001) * 1_000_000_000)) }
                                catch { return }
                                self?.resumeCorpusDisposition(for: key, with: nil, matching: id)
                            }
                            if !sendLargePayload(.connectedCorpusTransferOpen(open)) {
                                resumeCorpusDisposition(for: key, with: nil, matching: id)
                            }
                        }
                    } catch { continuation.resume(returning: nil) }
                }
            } onCancel: {
                Task { @MainActor [weak self] in self?.resumeCorpusDisposition(for: key, with: nil, matching: id) }
            }
            if let result { return result }
        }
        return nil
    }

    @discardableResult
    func resolveConnectedCorpusDisposition(_ disposition: ConnectedCorpusTransferDisposition) -> Bool {
        let key = CorpusDispositionKey(
            sessionID: disposition.sessionID,
            partitionIndex: disposition.partitionIndex
        )
        guard corpusDispositionContinuations[key] != nil else { return false }
        resumeCorpusDisposition(for: key, with: disposition)
        return true
    }

    func sendConnectedCorpusFinalizeAndWait(_ finalize: ConnectedCorpusTransferFinalize,
        timeoutSeconds: TimeInterval = 120, maximumAttempts: Int = 3) async -> ConnectedCorpusTransferFinalAck? {
        for _ in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled { return nil }
            let id = UUID()
            let result: ConnectedCorpusTransferFinalAck? = await withTaskCancellationHandler {
                await withCheckedContinuation { continuation in
                    do {
                        try withMessageOwnership(.connectedCorpusTransferFinalize(finalize)) {
                            guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                            resumeCorpusFinalAck(sessionID: finalize.sessionID, with: nil)
                            corpusFinalAckContinuations[finalize.sessionID] = SyncReplyWaiter(id: id, continuation: continuation)
                            corpusFinalAckTimeoutTasks[finalize.sessionID] = Task { [weak self] in
                                do { try await Task.sleep(nanoseconds: UInt64(max(timeoutSeconds, 0.001) * 1_000_000_000)) }
                                catch { return }
                                self?.resumeCorpusFinalAck(sessionID: finalize.sessionID, with: nil, matching: id)
                            }
                            if !sendLargePayload(.connectedCorpusTransferFinalize(finalize)) {
                                resumeCorpusFinalAck(sessionID: finalize.sessionID, with: nil, matching: id)
                            }
                        }
                    } catch { continuation.resume(returning: nil) }
                }
            } onCancel: {
                Task { @MainActor [weak self] in self?.resumeCorpusFinalAck(sessionID: finalize.sessionID, with: nil, matching: id) }
            }
            if let result { return result }
        }
        return nil
    }

    private func resumeCorpusFinalAck(sessionID: UUID, with ack: ConnectedCorpusTransferFinalAck?, matching id: UUID? = nil) {
        if let id, corpusFinalAckContinuations[sessionID]?.id != id { return }
        corpusFinalAckTimeoutTasks.removeValue(forKey: sessionID)?.cancel()
        corpusFinalAckContinuations.removeValue(forKey: sessionID)?.resume(returning: ack)
    }

    @discardableResult
    func resolveConnectedCorpusFinalAck(_ acknowledgement: ConnectedCorpusTransferFinalAck) -> Bool {
        guard let continuation = corpusFinalAckContinuations.removeValue(forKey: acknowledgement.sessionID) else {
            return false
        }
        corpusFinalAckTimeoutTasks.removeValue(forKey: acknowledgement.sessionID)?.cancel()
        continuation.resume(returning: acknowledgement)
        return true
    }

    func sendConnectedCorpusCancelAndWait(_ cancel: ConnectedCorpusTransferCancel,
        timeoutSeconds: TimeInterval = 20) async -> ConnectedCorpusTransferCancelAck? {
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                do {
                    try withMessageOwnership(.connectedCorpusTransferCancel(cancel)) {
                        guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                        resumeCorpusCancelAck(sessionID: cancel.sessionID, with: nil)
                        corpusCancelAckContinuations[cancel.sessionID] = SyncReplyWaiter(id: id, continuation: continuation)
                        corpusCancelAckTimeoutTasks[cancel.sessionID] = Task { [weak self] in
                            do { try await Task.sleep(nanoseconds: UInt64(max(timeoutSeconds, 0.001) * 1_000_000_000)) }
                            catch { return }
                            self?.resumeCorpusCancelAck(sessionID: cancel.sessionID, with: nil, matching: id)
                        }
                        if !sendLargePayload(.connectedCorpusTransferCancel(cancel)) {
                            resumeCorpusCancelAck(sessionID: cancel.sessionID, with: nil, matching: id)
                        }
                    }
                } catch { continuation.resume(returning: nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resumeCorpusCancelAck(sessionID: cancel.sessionID, with: nil, matching: id) }
        }
    }

    private func resumeCorpusCancelAck(sessionID: UUID, with ack: ConnectedCorpusTransferCancelAck?, matching id: UUID? = nil) {
        if let id, corpusCancelAckContinuations[sessionID]?.id != id { return }
        corpusCancelAckTimeoutTasks.removeValue(forKey: sessionID)?.cancel()
        corpusCancelAckContinuations.removeValue(forKey: sessionID)?.resume(returning: ack)
    }

    @discardableResult
    func resolveConnectedCorpusCancelAck(_ acknowledgement: ConnectedCorpusTransferCancelAck) -> Bool {
        guard let continuation = corpusCancelAckContinuations.removeValue(forKey: acknowledgement.sessionID) else {
            return false
        }
        corpusCancelAckTimeoutTasks.removeValue(forKey: acknowledgement.sessionID)?.cancel()
        continuation.resume(returning: acknowledgement)
        return true
    }

    func cancelAllConnectedCorpusWaiters() {
        for key in Array(corpusDispositionContinuations.keys) {
            resumeCorpusDisposition(for: key, with: nil)
        }
        for sessionID in Array(corpusFinalAckContinuations.keys) {
            corpusFinalAckTimeoutTasks.removeValue(forKey: sessionID)?.cancel()
            corpusFinalAckContinuations.removeValue(forKey: sessionID)?.resume(returning: nil)
        }
        for sessionID in Array(corpusCancelAckContinuations.keys) {
            corpusCancelAckTimeoutTasks.removeValue(forKey: sessionID)?.cancel()
            corpusCancelAckContinuations.removeValue(forKey: sessionID)?.resume(returning: nil)
        }
    }

    private func resumeCorpusDisposition(
        for key: CorpusDispositionKey,
        with disposition: ConnectedCorpusTransferDisposition?, matching id: UUID? = nil
    ) {
        if let id, corpusDispositionContinuations[key]?.id != id { return }
        guard let continuation = corpusDispositionContinuations.removeValue(forKey: key) else { return }
        corpusDispositionTimeoutTasks.removeValue(forKey: key)?.cancel()
        continuation.resume(returning: disposition)
    }

    private func sendConnectedTransferChunkWithRetry(
        _ chunk: ConnectedTransferChunk,
        binaryFrameVersion: Int?,
        timeout: TimeInterval,
        maximumAttempts: Int,
        onInitialSend: (() -> Void)? = nil
    ) async -> ConnectedTransferAck? {
        for attempt in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled || receivedConnectedTransferAborts[chunk.transferID] != nil {
                if attempt == 0 { onInitialSend?() }
                return nil
            }
            guard let acknowledgement = await sendConnectedTransferChunkAndWait(
                chunk,
                binaryFrameVersion: binaryFrameVersion,
                timeout: timeout,
                onSend: attempt == 0 ? onInitialSend : nil
            ) else {
                continue
            }
            guard acknowledgement.sha256 == chunk.sha256 else { return nil }
            return acknowledgement
        }
        return nil
    }

    private func sendConnectedTransferChunkAndWait(_ chunk: ConnectedTransferChunk, binaryFrameVersion: Int?,
        timeout: TimeInterval, onSend: (() -> Void)? = nil) async -> ConnectedTransferAck? {
        let key = ConnectedTransferAckWaiterKey(transferID: chunk.transferID, sequence: chunk.sequence)
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                defer { onSend?() }
                do {
                    try withMessageOwnership(.connectedTransferChunk(chunk)) {
                        guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                        resumeConnectedTransferAckWaiter(for: key, with: nil)
                        connectedTransferAckContinuations[key] = SyncReplyWaiter(id: id, continuation: continuation)
                        connectedTransferAckTimeoutTasks[key] = Task { [weak self] in
                            do { try await Task.sleep(nanoseconds: UInt64(max(timeout, 0.001) * 1_000_000_000)) }
                            catch { return }
                            self?.resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id)
                        }
                        let sent = binaryFrameVersion.map { sendConnectedTransferBinaryChunk(chunk, version: $0) }
                            ?? sendLargePayload(.connectedTransferChunk(chunk))
                        if !sent { resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id) }
                    }
                } catch { continuation.resume(returning: nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id) }
        }
    }

    private func sendConnectedTransferMessageWithRetry(
        _ message: SyncMessage,
        transferID: UUID,
        sequence: Int,
        expectedSHA256: String,
        timeout: TimeInterval,
        maximumAttempts: Int
    ) async -> ConnectedTransferAck? {
        for _ in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled || receivedConnectedTransferAborts[transferID] != nil { return nil }
            guard let acknowledgement = await sendConnectedTransferMessageAndWait(
                message,
                transferID: transferID,
                sequence: sequence,
                timeout: timeout
            ) else { continue }
            guard acknowledgement.sha256 == expectedSHA256 else { return nil }
            return acknowledgement
        }
        return nil
    }

    private func sendConnectedTransferMessageAndWait(_ message: SyncMessage, transferID: UUID,
        sequence: Int, timeout: TimeInterval) async -> ConnectedTransferAck? {
        let key = ConnectedTransferAckWaiterKey(transferID: transferID, sequence: sequence)
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                do {
                    try withMessageOwnership(message) {
                        guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                        resumeConnectedTransferAckWaiter(for: key, with: nil)
                        connectedTransferAckContinuations[key] = SyncReplyWaiter(id: id, continuation: continuation)
                        connectedTransferAckTimeoutTasks[key] = Task { [weak self] in
                            do { try await Task.sleep(nanoseconds: UInt64(max(timeout, 0.001) * 1_000_000_000)) }
                            catch { return }
                            self?.resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id)
                        }
                        if !sendLargePayload(message) { resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id) }
                    }
                } catch { continuation.resume(returning: nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resumeConnectedTransferAckWaiter(for: key, with: nil, matching: id) }
        }
    }

    private func sendConnectedTransferCompletionWithRetry(
        _ complete: ConnectedTransferComplete,
        timeout: TimeInterval,
        maximumAttempts: Int
    ) async -> ConnectedTransferFinalAck? {
        for _ in 0..<max(maximumAttempts, 1) {
            if Task.isCancelled || receivedConnectedTransferAborts[complete.transferID] != nil { return nil }
            if let acknowledgement = await sendConnectedTransferCompletionAndWait(complete, timeout: timeout) {
                return acknowledgement
            }
        }
        return nil
    }

    private func sendConnectedTransferCompletionAndWait(_ complete: ConnectedTransferComplete,
        timeout: TimeInterval) async -> ConnectedTransferFinalAck? {
        let id = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                do {
                    try withMessageOwnership(.connectedTransferComplete(complete)) {
                        guard !Task.isCancelled else { continuation.resume(returning: nil); return }
                        resumeConnectedTransferFinalAckWaiter(transferID: complete.transferID, with: nil)
                        connectedTransferFinalAckContinuations[complete.transferID] = SyncReplyWaiter(id: id, continuation: continuation)
                        connectedTransferFinalAckTimeoutTasks[complete.transferID] = Task { [weak self] in
                            do { try await Task.sleep(nanoseconds: UInt64(max(timeout, 0.001) * 1_000_000_000)) }
                            catch { return }
                            self?.resumeConnectedTransferFinalAckWaiter(transferID: complete.transferID, with: nil, matching: id)
                        }
                        if !sendLargePayload(.connectedTransferComplete(complete)) {
                            resumeConnectedTransferFinalAckWaiter(transferID: complete.transferID, with: nil, matching: id)
                        }
                    }
                } catch { continuation.resume(returning: nil) }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resumeConnectedTransferFinalAckWaiter(transferID: complete.transferID, with: nil, matching: id) }
        }
    }

    private func resumeConnectedTransferAckWaiter(
        for key: ConnectedTransferAckWaiterKey,
        with acknowledgement: ConnectedTransferAck?, matching id: UUID? = nil
    ) {
        if let id, connectedTransferAckContinuations[key]?.id != id { return }
        guard let continuation = connectedTransferAckContinuations.removeValue(forKey: key) else { return }
        connectedTransferAckTimeoutTasks.removeValue(forKey: key)?.cancel()
        continuation.resume(returning: acknowledgement)
    }

    private func resumeConnectedTransferFinalAckWaiter(
        transferID: UUID,
        with acknowledgement: ConnectedTransferFinalAck?, matching id: UUID? = nil
    ) {
        if let id, connectedTransferFinalAckContinuations[transferID]?.id != id { return }
        guard let continuation = connectedTransferFinalAckContinuations.removeValue(
            forKey: transferID
        ) else { return }
        connectedTransferFinalAckTimeoutTasks.removeValue(forKey: transferID)?.cancel()
        continuation.resume(returning: acknowledgement)
    }

    private func abortConnectedTransfer(
        transferID: UUID,
        jobID: UUID,
        reason: ConnectedTransferAbortReason,
        message: String
    ) -> ConnectedTransferSendResult {
        let abort = ConnectedTransferAbort(transferID: transferID, jobID: jobID, reason: reason, message: message)
        return (try? ConnectedCorpusOperationReceipt.withCurrentOwnership {
            cancelConnectedTransferWaiters(transferID: transferID)
            _ = sendLargePayload(.connectedTransferAbort(abort))
            return ConnectedTransferSendResult.failure(abort)
        }) ?? .failure(abort)
    }

    /// Applies deterministic Sync/Mac-export state for UI tests without a real
    /// Multipeer connection. Safe no-op outside `--uitesting` launches.
    func configureForUITestingIfNeeded() {
        guard TestMode.isUITesting else { return }

        switch TestMode.syncState {
        case "connected":
            connectionState = .connected
            connectedPeerName = "Test Mac"
        case "connecting":
            connectionState = .connecting
            connectedPeerName = nil
            remoteCapabilities = nil
            macDestinationStatus = nil
        default:
            connectionState = .disconnected
            connectedPeerName = nil
            remoteCapabilities = nil
            macDestinationStatus = nil
        }

        guard connectionState == .connected,
              TestMode.macExportStatus != "none" else { return }

        let activeJobID = TestMode.macExportStatus == "busy"
            ? UUID(uuidString: "00000000-0000-0000-0000-000000000266")
            : nil
        let destinationFolderSelected = TestMode.macExportStatus != "noFolder"
        let folderAccessHealthy = TestMode.macExportStatus != "accessDenied"
        let isReadyForExports = TestMode.macExportStatus == "ready"
        let capabilities = SyncPeerCapabilities.current(platform: .macOS)

        remoteCapabilities = capabilities
        macDestinationStatus = MacDestinationStatus(
            isConnected: true,
            isReadyForExports: isReadyForExports,
            destinationFolderSelected: destinationFolderSelected,
            folderAccessHealthy: folderAccessHealthy,
            destinationDisplayName: destinationFolderSelected ? "TestMacVault" : nil,
            destinationPathForDisplay: destinationFolderSelected ? TestMode.macDestinationPath : nil,
            lastError: TestMode.macExportStatus == "accessDenied" ? "Mac folder access denied" : nil,
            activeJobID: activeJobID,
            capabilities: capabilities
        )
    }

    // MARK: - Sending Messages

    /// Avoid publishing the same transport failure repeatedly. `lastError` is
    /// observed by SwiftUI and by the destination-status publisher, so duplicate
    /// assignments during connection churn can otherwise create a feedback loop.
    private func recordLastError(_ message: String) {
        guard lastError != message else { return }
        lastError = message
    }

    private func withMessageOwnership<Result>(_ message: SyncMessage, operation: () throws -> Result) throws -> Result {
        try ConnectedCorpusOperationReceipt.withCurrentMessageOwnership(message) {
            if let receipt = ConnectedCorpusOperationReceipt.bound(to: message) {
                try receipt.validatePeer(source: installationID, destination: remoteCapabilities?.installationID)
            }
            return try operation()
        }
    }

    /// Send a `SyncMessage` to all connected peers.
    func send(_ message: SyncMessage) {
        if case .appleContext = message, !canUsePhoneContextAutomation { return }
        guard contextAutomationOutboundAdmission?(message) != false else { return }
        do { try withMessageOwnership(message) { sendOwnedMessage(message) } }
        catch { return }
    }

    private func sendOwnedMessage(_ message: SyncMessage) {
        #if DEBUG
        testMessageSendObserver?(message)
        if let enqueue = testReliablePayloadEnqueue {
            _ = try? withMessageOwnership(message) { enqueue(message, try encoder.encode(message)) }
            return
        }
        #endif
        if activeTransport == .manualIP {
            do {
                try sendManualMessage(message)
                DiagnosticRecorder.shared.record(.messageSent, fields: [.transport: .text("manual_ip")])
                logger.info("Sent manual IP message: \(message.operationalName, privacy: .public)")
            } catch {
                if let error = error as? ConnectedCorpusOutboundStoreError,
                   error == .checkpointSuperseded || error == .expired { return }
                DiagnosticRecorder.shared.record(.transportError, fields: DiagnosticRecorder.errorFields(error))
                logger.error("Failed to send manual IP message: \(error.localizedDescription)")
                recordLastError("Send failed: \(error.localizedDescription)")
            }
            return
        }

        guard let peer = connectedMultipeerPeerID,
              session.connectedPeers.contains(peer) else {
            logger.warning("Cannot send — no connected peer")
            recordLastError("No connected device")
            markMultipeerDisconnectedIfNeeded()
            return
        }

        do {
            let data = try encoder.encode(message)
            try withMessageOwnership(message) { try session.send(data, toPeers: [peer], with: .reliable) }
            DiagnosticRecorder.shared.record(.messageSent)
            logger.info("Sent message: \(message.operationalName, privacy: .public)")
        } catch {
            if let error = error as? ConnectedCorpusOutboundStoreError,
               error == .checkpointSuperseded || error == .expired { return }
            DiagnosticRecorder.shared.record(.transportError, fields: DiagnosticRecorder.errorFields(error))
            logger.error("Failed to send message: \(error.localizedDescription)")
            recordLastError("Send failed: \(error.localizedDescription)")
        }
    }

    /// Send a `SyncMessage` using streaming for large payloads.
    @discardableResult
    func sendLargePayload(_ message: SyncMessage) -> Bool {
        if case .appleContext = message, !canUsePhoneContextAutomation { return false }
        guard contextAutomationOutboundAdmission?(message) != false else { return false }
        return (try? withMessageOwnership(message) { sendOwnedLargePayload(message) }) ?? false
    }

    private func sendOwnedLargePayload(_ message: SyncMessage) -> Bool {
        #if DEBUG
        testMessageSendObserver?(message)
        if let enqueue = testReliablePayloadEnqueue {
            return (try? withMessageOwnership(message) { enqueue(message, try encoder.encode(message)) }) ?? false
        }
        #endif
        if activeTransport == .manualIP {
            do {
                try sendManualMessage(message)
                logger.info("Sent manual IP payload: \(message.operationalName, privacy: .public)")
                return true
            } catch {
                if let error = error as? ConnectedCorpusOutboundStoreError,
                   error == .checkpointSuperseded || error == .expired { return false }
                logger.error("Failed to encode/send manual IP payload: \(error.localizedDescription)")
                recordLastError("Send failed: \(error.localizedDescription)")
                return false
            }
        }

        guard let peer = connectedMultipeerPeerID,
              session.connectedPeers.contains(peer) else {
            logger.warning("Cannot send — no connected peer")
            recordLastError("No connected device")
            markMultipeerDisconnectedIfNeeded()
            return false
        }

        do {
            let data = try encoder.encode(message)

            // For payloads > 100KB, use resource transfer for reliability
            if data.count > 100_000 {
                let tempURL = try ConnectedTransferFile.makeRestrictedTemporaryFile(prefix: "sync-resource")
                var enqueued = false
                defer { if !enqueued { try? FileManager.default.removeItem(at: tempURL) } }
                try data.write(to: tempURL)
                let receipt = ConnectedCorpusOperationReceipt.bound(to: message)
                try withMessageOwnership(message) {
                    session.sendResource(at: tempURL, withName: "sync-payload", toPeer: peer) { error in
                        try? FileManager.default.removeItem(at: tempURL)
                        if let error {
                            Task { @MainActor in
                                if let receipt {
                                    guard self.connectedMultipeerPeerID == peer else { return }
                                    do {
                                        try receipt.validate()
                                        try receipt.validatePeer(source: self.installationID, destination: self.remoteCapabilities?.installationID)
                                    } catch { return }
                                }
                                self.logger.error("Resource send failed: \(error.localizedDescription)")
                                self.recordLastError("Send failed: \(error.localizedDescription)")
                            }
                        }
                    }
                    enqueued = true
                }
                logger.info("Sending large payload via resource transfer (\(data.count) bytes)")
            } else {
                try withMessageOwnership(message) { try session.send(data, toPeers: [peer], with: .reliable) }
                logger.info("Sent message (\(data.count) bytes)")
            }
            return true
        } catch {
            if let error = error as? ConnectedCorpusOutboundStoreError,
               error == .checkpointSuperseded || error == .expired { return false }
            logger.error("Failed to encode/send message: \(error.localizedDescription)")
            recordLastError("Send failed: \(error.localizedDescription)")
            return false
        }
    }

    private func sendConnectedTransferBinaryChunk(_ chunk: ConnectedTransferChunk, version: Int) -> Bool {
        let message = SyncMessage.connectedTransferChunk(chunk)
        return (try? withMessageOwnership(message) {
            #if DEBUG
            testMessageSendObserver?(message)
            #endif
            let frame = try ConnectedTransferBinaryFrame.encode(chunk, version: version)
            #if DEBUG
            if let enqueue = testReliableBinaryEnqueue {
                return try withMessageOwnership(message) { enqueue(frame) }
            }
            #endif
            guard activeTransport == .multipeer, let peer = connectedMultipeerPeerID,
                  session.connectedPeers.contains(peer) else { return false }
            try withMessageOwnership(message) { try session.send(frame, toPeers: [peer], with: .reliable) }
            logger.info("Sent binary connected-transfer frame (\(frame.count) bytes)")
            return true
        }) ?? false
    }

    // MARK: - Keep-Awake Helpers

    /// Prevent the device from sleeping and request background execution time while syncing.
    private func beginKeepAwake() {
        logger.info("Sync started — preventing idle sleep")
        IdleTimerCoordinator.shared.beginActivity(idleTimerActivityID)

        #if os(iOS)
        // Request background execution time so the sync survives brief app-backgrounding.
        // Foreground reconciliation may reassert this while an existing token
        // is still valid, so never replace a live token with an unbalanced one.
        guard backgroundTaskID == .invalid else { return }
        backgroundTaskID = UIApplication.shared.beginBackgroundTask(withName: "HealthMD-Sync") { [weak self] in
            // Expiration handler — system is about to kill background time
            Task { @MainActor in
                self?.logger.warning("Background time expiring — ending background task")
                self?.endBackgroundTask()
            }
        }
        #endif
    }

    /// Release the sync idle-timer assertion and end background execution time.
    private func endKeepAwake() {
        logger.info("Sync finished — releasing idle-sleep assertion")
        IdleTimerCoordinator.shared.endActivity(idleTimerActivityID)
        #if os(iOS)
        endBackgroundTask()
        #endif
    }

    #if os(iOS)
    private func endBackgroundTask() {
        guard backgroundTaskID != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTaskID)
        backgroundTaskID = .invalid
    }
    #endif

    // MARK: - Nearby peer authentication

    static let nearbyPairingRequiredMessage =
        "Nearby sync needs a one-time pairing. Update Health.md on both devices, then pair them with the Manual IP pairing code."

    private var nearbyRole: NearbyPeerAuthentication.Role {
        #if os(iOS)
        return .iphone
        #else
        return .mac
        #endif
    }

    private var hasNearbyPairing: Bool {
        #if os(iOS)
        return manualIPTrustState.trustedMac != nil
        #else
        return !manualIPTrustState.trustedClients.isEmpty
        #endif
    }

    private func nearbySecret(for installationID: UUID) -> Data? {
        #if os(iOS)
        guard let mac = manualIPTrustState.trustedMac, mac.installationID == installationID,
              mac.reconnectSecret.count == ManualIPSyncSecurity.reconnectSecretByteCount else { return nil }
        return mac.reconnectSecret
        #else
        guard let client = manualIPTrustState.trustedClient(installationID: installationID),
              client.reconnectSecret.count == ManualIPSyncSecurity.reconnectSecretByteCount else { return nil }
        return client.reconnectSecret
        #endif
    }

    private func sendNearbyAuthenticationFrame(_ frame: Data, to peer: MCPeerID) {
        #if DEBUG
        if let sink = testNearbyAuthenticationFrameSink { sink(frame); return }
        #endif
        do { try session.send(frame, toPeers: [peer], with: .reliable) }
        catch { failNearbyAuthentication(reason: "send failed") }
    }

    private func beginNearbyAuthentication(with peer: MCPeerID) {
        resetNearbyAuthentication()
        // The invitation timeout no longer applies; the handshake timeout takes over.
        nearbyInvitationTimeoutTask?.cancel()
        nearbyInvitationTimeoutTask = nil
        guard hasNearbyPairing else {
            failNearbyAuthentication(reason: "not paired")
            return
        }
        let nonce = ManualIPSyncSecurity.randomNonce(byteCount: NearbyPeerAuthentication.nonceByteCount)
        nearbyAuthentication = NearbyAuthenticationAttempt(peerID: peer, localNonce: nonce)
        nearbyAuthenticationTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(NearbyPeerAuthentication.handshakeTimeout * 1_000_000_000))
            guard !Task.isCancelled, let self, self.nearbyAuthentication?.peerID.isEqual(peer) == true else { return }
            self.failNearbyAuthentication(reason: "timed out")
        }
        sendNearbyAuthenticationFrame(
            NearbyPeerAuthentication.helloFrame(installationID: installationID, nonce: nonce),
            to: peer
        )
    }

    private func handleNearbyAuthenticationFrame(_ data: Data, from peer: MCPeerID) {
        guard var attempt = nearbyAuthentication, attempt.peerID.isEqual(peer),
              let frame = NearbyPeerAuthentication.parse(data) else {
            logger.warning("Ignoring unexpected nearby authentication frame")
            return
        }
        switch frame {
        case .hello(let remoteID, let remoteNonce):
            guard attempt.remoteNonce == nil, remoteID != installationID,
                  let secret = nearbySecret(for: remoteID) else {
                failNearbyAuthentication(reason: "unknown peer")
                return
            }
            attempt.remoteInstallationID = remoteID
            attempt.remoteNonce = remoteNonce
            attempt.secret = secret
            nearbyAuthentication = attempt
            let proof = NearbyPeerAuthentication.proof(
                secret: secret,
                senderRole: nearbyRole,
                senderInstallationID: installationID,
                senderNonce: attempt.localNonce,
                receiverInstallationID: remoteID,
                receiverNonce: remoteNonce
            )
            sendNearbyAuthenticationFrame(NearbyPeerAuthentication.proofFrame(proof), to: peer)
        case .proof(let candidate):
            guard let remoteID = attempt.remoteInstallationID,
                  let remoteNonce = attempt.remoteNonce,
                  let secret = attempt.secret,
                  NearbyPeerAuthentication.proofIsValid(
                      candidate,
                      secret: secret,
                      senderRole: nearbyRole.opposite,
                      senderInstallationID: remoteID,
                      senderNonce: remoteNonce,
                      receiverInstallationID: installationID,
                      receiverNonce: attempt.localNonce
                  ) else {
                failNearbyAuthentication(reason: "proof rejected")
                return
            }
            completeNearbyAuthentication(peer: peer, installationID: remoteID)
        }
    }

    private func completeNearbyAuthentication(peer: MCPeerID, installationID remoteID: UUID) {
        nearbyAuthenticationTimeoutTask?.cancel()
        nearbyAuthenticationTimeoutTask = nil
        nearbyAuthentication = nil
        authenticatedMultipeerPeerID = peer
        verifiedNearbyInstallationID = remoteID
        nearbyAttemptPlanner.connected(peer)
        cancelNearbyConnectionTasks()
        nearbyRetryRound = 0
        logger.info("Authenticated nearby peer: \(peer.displayName)")
        connectedMultipeerPeerID = peer
        activeTransport = .multipeer
        lastDisconnectWasUserInitiated = false
        connectionState = .connected
        connectedPeerName = peer.displayName
        lastError = nil
        startConnectionHeartbeat()
        send(.hello(localCapabilities))
    }

    private func failNearbyAuthentication(reason: String) {
        logger.warning("Nearby authentication failed: \(reason, privacy: .public)")
        resetNearbyAuthentication()
        recordLastError(Self.nearbyPairingRequiredMessage)
        session.disconnect()
    }

    private func resetNearbyAuthentication() {
        nearbyAuthenticationTimeoutTask?.cancel()
        nearbyAuthenticationTimeoutTask = nil
        nearbyAuthentication = nil
        authenticatedMultipeerPeerID = nil
        verifiedNearbyInstallationID = nil
    }

    // MARK: - Private Helpers

    private func enqueueMultipeerData(
        _ data: Data,
        from peerID: MCPeerID,
        sequence: Int
    ) {
        pendingInboundMessages[sequence] = (data, peerID)
        while let pending = pendingInboundMessages.removeValue(forKey: nextInboundSequence) {
            nextInboundSequence += 1
            handleReceivedData(pending.data, fromPeer: pending.peerID)
        }
    }

    private func handleReceivedData(_ data: Data, fromPeer peerID: MCPeerID? = nil) {
        if peerID != nil, activeTransport != .multipeer {
            logger.info("Ignoring queued Multipeer message while manual IP is active")
            return
        }
        if let peerID,
           let activePeer = connectedMultipeerPeerID,
           !activePeer.isEqual(peerID) {
            logger.info("Ignoring message from non-active peer \(peerID.displayName)")
            return
        }
        if let peerID {
            if NearbyPeerAuthentication.isAuthenticationFrame(data) {
                handleNearbyAuthenticationFrame(data, from: peerID)
                return
            }
            guard authenticatedMultipeerPeerID?.isEqual(peerID) == true else {
                logger.warning("Dropping message from unauthenticated nearby peer")
                return
            }
        } else if NearbyPeerAuthentication.isAuthenticationFrame(data) {
            return
        }
        do {
            let message: SyncMessage
            if ConnectedTransferBinaryFrame.isBinaryFrame(data) {
                let decoded = try ConnectedTransferBinaryFrame.decode(data)
                guard activeTransport == .multipeer,
                      let peerID,
                      peerID == connectedMultipeerPeerID,
                      session.connectedPeers.contains(peerID),
                      let remoteCapabilities,
                      localCapabilities.negotiateConnectedTransferTransport(
                          with: remoteCapabilities
                      )?.binaryFrameVersion == decoded.version else {
                    throw ConnectedTransferBinaryFrame.FrameError.unsupportedVersion
                }
                message = .connectedTransferChunk(decoded.chunk)
            } else {
                message = try decoder.decode(SyncMessage.self, from: data)
            }
            if case .appleContext = message, !canUsePhoneContextAutomation { return }
            if case .hello(let capabilities) = message,
               let verified = authenticatedContextPeerID,
               (capabilities.installationID != verified || capabilities.platform == localCapabilities.platform) { return }
            if peerID != nil, case .hello(let capabilities) = message,
               let verified = verifiedNearbyInstallationID,
               capabilities.installationID != verified { return }
            if case .hello(let capabilities) = message,
               authenticatedContextPeerID != nil {
                // Negotiation must be visible before another encrypted frame in
                // this ordered receive batch. App routers still own hello side effects.
                remoteCapabilities = capabilities
            }
            DiagnosticRecorder.shared.record(.messageReceived, fields: [.byteCount: .integer(Int64(data.count))])
            logger.info("Received message: \(message.operationalName, privacy: .public)")
            if let peerID, restoreMultipeerConnectionIfNeeded(from: peerID) {
                send(.hello(localCapabilities))
            }
            onMessageReceived?(message)
        } catch {
            logger.error("Failed to decode received message: \(error.localizedDescription)")
            lastError = "Decode error: \(error.localizedDescription)"
        }
    }

    @discardableResult
    private func restoreMultipeerConnectionIfNeeded(from peerID: MCPeerID) -> Bool {
        guard activeTransport != .manualIP else { return false }

        let wasConnectedToSamePeer = connectionState == .connected
            && (connectedMultipeerPeerID?.isEqual(peerID) == true)
        let switchedPeer = connectedMultipeerPeerID != nil
            && connectedMultipeerPeerID?.isEqual(peerID) != true

        if let pendingPeer = nearbyAttemptPlanner.pendingPeer,
           !pendingPeer.isEqual(peerID) {
            session.cancelConnectPeer(pendingPeer)
        }
        nearbyAttemptPlanner.connected(peerID)
        cancelNearbyConnectionTasks()
        nearbyRetryRound = 0
        connectedMultipeerPeerID = peerID

        if switchedPeer {
            remoteCapabilities = nil
            macDestinationStatus = nil
        }

        guard !wasConnectedToSamePeer else { return false }

        let recoveredFromDisconnectedState = connectionState != .connected
        activeTransport = .multipeer
        connectionState = .connected
        connectedPeerName = peerID.displayName
        lastError = nil
        startConnectionHeartbeat()
        return recoveredFromDisconnectedState || switchedPeer
    }

    private func startConnectionHeartbeat() {
        guard connectionHeartbeatTask == nil else { return }
        connectionHeartbeatTask = Task { @MainActor [weak self] in
            while let self, !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                guard !Task.isCancelled, self.connectionState == .connected else { break }
                self.send(.ping)
            }
            self?.connectionHeartbeatTask = nil
        }
    }

    private func stopConnectionHeartbeat() {
        connectionHeartbeatTask?.cancel()
        connectionHeartbeatTask = nil
    }

    private func markMultipeerDisconnectedIfNeeded() {
        guard activeTransport == .multipeer,
              connectionState == .connected,
              session.connectedPeers.isEmpty else { return }

        let disconnectedPeer = connectedMultipeerPeerID
        stopConnectionHeartbeat()
        connectedMultipeerPeerID = nil
        lastDisconnectWasUserInitiated = false
        connectionState = .disconnected
        connectedPeerName = nil
        remoteCapabilities = nil
        macDestinationStatus = nil
        latestMacExportMessage = nil
        activeMacExportProgress = nil
        lastMacExportResult = nil
        lastMacExportFailure = nil
        cancelAllMacExportStreamAckWaiters()
        cancelAllConnectedTransferWaiters()
        cancelAllConnectedCorpusWaiters()
        if isSyncing {
            isSyncing = false
        }
        guard let disconnectedPeer,
              nearbyAutomaticConnectionsEnabled,
              browser != nil else { return }
        nearbyAttemptPlanner.activePeerDisconnected(disconnectedPeer)
        recycleNearbyBrowser(reason: "peer disconnected")
    }

    // MARK: - Manual IP / Tailscale Transport

    private enum ManualIPSyncError: LocalizedError {
        case notConnected
        case notPaired
        case invalidFrame
        case frameTooLarge

        var errorDescription: String? {
            switch self {
            case .notConnected: return "Manual IP connection is not active."
            case .notPaired: return "Manual IP connection is not paired yet."
            case .invalidFrame: return "Manual IP message frame is invalid."
            case .frameTooLarge: return "Manual IP message is too large."
            }
        }
    }

    private func isCurrentManualConnection(_ connection: NWConnection) -> Bool {
        manualConnection === connection
    }

    private func sendManualMessage(_ message: SyncMessage) throws {
        try withMessageOwnership(message) {
            guard let manualConnection else { throw ManualIPSyncError.notConnected }
            guard let manualSessionKey, manualConnectionHasPaired else { throw ManualIPSyncError.notPaired }
            let data = try encoder.encode(message)
            let encryptedFrame = try ManualIPSyncSecurity.seal(data, using: manualSessionKey)
            try sendManualPacket(.encrypted(encryptedFrame), on: manualConnection)
        }
    }

    private func sendManualPacket(_ packet: ManualIPSyncPacket, on connection: NWConnection) throws {
        let packetData = try encoder.encode(packet)
        guard packetData.count <= ManualIPSyncSecurity.maxFrameSize else {
            throw ManualIPSyncError.frameTooLarge
        }
        var framedData = Data()
        framedData.appendManualIPLengthPrefix(packetData.count)
        framedData.append(packetData)
        let receipt = ConnectedCorpusOperationReceipt.pinned.wrappedValue
        try ConnectedCorpusOperationReceipt.withCurrentOwnership {
            connection.send(content: framedData, completion: .contentProcessed { [weak self] error in
            guard let error, let strongSelf = self else { return }
            Task { @MainActor in
                guard strongSelf.isCurrentManualConnection(connection) else { return }
                if let receipt {
                    do {
                        try receipt.validate()
                        try receipt.validatePeer(source: strongSelf.installationID, destination: strongSelf.remoteCapabilities?.installationID)
                    } catch { return }
                }
                strongSelf.logger.error("Manual IP send failed: \(error.localizedDescription)")
                strongSelf.lastError = "Manual IP send failed: \(error.localizedDescription)"
                strongSelf.handleManualConnectionEnded(errorMessage: error.localizedDescription)
            }
            })
        }
    }

    private func startManualReceiveLoop(on connection: NWConnection) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 256 * 1_024) { [weak self] data, _, isComplete, error in
            guard let strongSelf = self else { return }
            Task { @MainActor in
                guard strongSelf.isCurrentManualConnection(connection) else { return }
                if let data, !data.isEmpty {
                    strongSelf.manualReceiveBuffer.append(data)
                    strongSelf.processManualReceiveBuffer(connection: connection)
                }
                if let error {
                    strongSelf.logger.error("Manual IP receive failed: \(error.localizedDescription)")
                    strongSelf.handleManualConnectionEnded(errorMessage: error.localizedDescription)
                    return
                }
                if isComplete {
                    strongSelf.handleManualConnectionEnded(errorMessage: nil)
                    return
                }
                strongSelf.startManualReceiveLoop(on: connection)
            }
        }
    }

    private func processManualReceiveBuffer(connection: NWConnection) {
        while manualReceiveBuffer.count >= 8 {
            guard let packetLength = manualReceiveBuffer.manualIPLengthPrefix() else {
                lastError = "Manual IP frame has an invalid length."
                connection.cancel()
                return
            }
            guard packetLength <= ManualIPSyncSecurity.maxFrameSize else {
                lastError = "Manual IP frame is too large."
                connection.cancel()
                return
            }
            guard manualReceiveBuffer.count >= 8 + packetLength else { return }

            let packetData = manualReceiveBuffer.subdata(in: 8..<(8 + packetLength))
            manualReceiveBuffer.removeSubrange(0..<(8 + packetLength))
            do {
                let packet = try decoder.decode(ManualIPSyncPacket.self, from: packetData)
                handleManualPacket(packet, connection: connection)
            } catch {
                logger.error("Failed to decode manual IP packet: \(error.localizedDescription)")
                lastError = "Manual IP decode failed: \(error.localizedDescription)"
                connection.cancel()
                return
            }
        }
    }

    private func handleManualPacket(_ packet: ManualIPSyncPacket, connection: NWConnection) {
        switch packet {
        case .pairingRequest(let request):
            #if os(macOS)
            handleManualPairingRequest(request, connection: connection)
            #else
            lastError = "Unexpected pairing request from Mac."
            connection.cancel()
            #endif
        case .pairingResponse(let response):
            #if os(iOS)
            handleManualPairingResponse(response, connection: connection)
            #else
            lastError = "Unexpected pairing response from iPhone."
            connection.cancel()
            #endif
        case .pairingRejected(let rejection):
            lastError = rejection.reason
            handleManualConnectionEnded(errorMessage: rejection.reason)
        case .encrypted(let frame):
            handleManualEncryptedFrame(frame)
        }
    }

    private func handleManualEncryptedFrame(_ frame: ManualIPEncryptedFrame) {
        guard let manualSessionKey, manualConnectionHasPaired else {
            lastError = "Manual IP message arrived before pairing completed."
            manualConnection?.cancel()
            return
        }
        do {
            let plaintext = try ManualIPSyncSecurity.open(frame, using: manualSessionKey)
            handleReceivedData(plaintext)
        } catch {
            logger.error("Failed to decrypt manual IP message: \(error.localizedDescription)")
            lastError = "Manual IP decrypt failed: \(error.localizedDescription)"
            manualConnection?.cancel()
        }
    }

    private func cancelManualConnection(updatePublicState: Bool = true) {
        manualConnection?.cancel()
        manualConnection = nil
        manualReceiveBuffer.removeAll(keepingCapacity: false)
        manualSessionKey = nil
        manualConnectionHasPaired = false
        verifiedManualInstallationID = nil
        #if os(iOS)
        manualClientPrivateKey = nil
        manualClientNonce = nil
        manualClientAuthentication = nil
        manualClientHost = nil
        manualClientPort = nil
        #endif
        #if os(macOS)
        manualServerPrivateKey = nil
        manualPairingTimeoutTask?.cancel()
        manualPairingTimeoutTask = nil
        #endif

        guard updatePublicState, activeTransport == .manualIP else { return }
        stopConnectionHeartbeat()
        lastDisconnectWasUserInitiated = false
        activeTransport = .multipeer
        connectedMultipeerPeerID = nil
        connectionState = .disconnected
        connectedPeerName = nil
        remoteCapabilities = nil
        macDestinationStatus = nil
        latestMacExportMessage = nil
        activeMacExportProgress = nil
        lastMacExportResult = nil
        lastMacExportFailure = nil
        cancelAllConnectedTransferWaiters()
        if isSyncing {
            isSyncing = false
        }
        resumeNearbyConnectionsAfterManualTransportIfNeeded()
    }

    private func handleManualConnectionEnded(errorMessage: String?) {
        if let errorMessage, activeTransport == .manualIP {
            lastError = "Manual IP disconnected: \(errorMessage)"
        }
        cancelManualConnection(updatePublicState: true)
    }

    private func completeManualPairing(peerName: String) {
        guard !isSyncing else {
            lastError = "Wait for the active nearby transfer to finish before switching connections."
            manualConnection?.cancel()
            return
        }
        #if os(macOS)
        manualPairingTimeoutTask?.cancel()
        manualPairingTimeoutTask = nil
        #endif
        suspendNearbyConnectionsForManualTransport()
        session.disconnect()
        connectedMultipeerPeerID = nil
        activeTransport = .manualIP
        lastDisconnectWasUserInitiated = false
        connectionState = .connected
        connectedPeerName = peerName
        manualConnectionHasPaired = true
        lastError = nil
        startConnectionHeartbeat()
        send(.hello(localCapabilities))
    }

    #if os(iOS)
    func connectToManualMac(host: String, port: UInt16 = 17_646, pairingCode: String) {
        let normalizedCode = ManualIPSyncSecurity.normalizedPairingCode(pairingCode)
        guard normalizedCode.count >= 4 else {
            lastError = "Enter the pairing code shown on your Mac."
            return
        }
        beginManualMacConnection(
            host: host,
            port: port,
            authentication: .pairingCode(normalizedCode)
        )
    }

    /// Reconnects to the securely saved Mac without retaining or reusing its
    /// short-lived pairing code.
    func connectToSavedManualMac(host: String, port: UInt16 = 17_646) {
        guard let trustedMac = manualIPTrustState.trustedMac,
              trustedMac.reconnectSecret.count == ManualIPSyncSecurity.reconnectSecretByteCount else {
            lastError = "Generate a new pairing code on your Mac to save this connection."
            refreshSavedManualIPConnectionState()
            return
        }
        beginManualMacConnection(
            host: host,
            port: port,
            authentication: .trustedMac(trustedMac)
        )
    }

    /// Called on launch/foreground activation after sync message handlers exist.
    /// A saved manual endpoint is preferred only while no connection attempt is
    /// already active; nearby discovery remains available if this attempt fails.
    func restoreSavedManualIPConnectionIfNeeded(afterUserEnabledSync: Bool = false) {
        if afterUserEnabledSync {
            lastDisconnectWasUserInitiated = false
        }
        guard UserDefaults.standard.bool(forKey: "syncEnabled"),
              connectionState == .disconnected,
              !lastDisconnectWasUserInitiated,
              let trustedMac = manualIPTrustState.trustedMac else { return }
        beginManualMacConnection(
            host: trustedMac.host,
            port: trustedMac.port,
            authentication: .trustedMac(trustedMac)
        )
    }

    func forgetSavedManualIPConnection() {
        manualIPTrustState.trustedMac = nil
        do {
            try manualIPTrustStore.saveState(manualIPTrustState)
            refreshSavedManualIPConnectionState()
        } catch {
            lastError = "Could not forget the saved Mac: \(error.localizedDescription)"
        }
    }

    private func refreshSavedManualIPConnectionState() {
        let trustedMac = manualIPTrustState.trustedMac
        hasSavedManualIPConnection = trustedMac != nil
        savedManualIPMacName = trustedMac?.displayName
    }

    private func beginManualMacConnection(
        host: String,
        port: UInt16,
        authentication: ManualIPClientAuthentication
    ) {
        guard !isSyncing else {
            lastError = "Wait for the active nearby transfer to finish before switching connections."
            return
        }
        let trimmedHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedHost.isEmpty else {
            lastError = "Enter your Mac's Tailscale IP address or hostname."
            return
        }
        guard let endpointPort = NWEndpoint.Port(rawValue: port) else {
            lastError = "Invalid manual IP port."
            return
        }

        UserDefaults.standard.set(trimmedHost, forKey: "manualIPLastHost")
        UserDefaults.standard.set(String(port), forKey: "manualIPLastPort")
        manualIPLastHost = trimmedHost

        // An explicit Manual IP attempt may be started while nearby is healthy.
        // Keep that authenticated session usable until the manual handshake has
        // succeeded; a failed manual attempt must not tear down the live peer.
        let preservesNearbyConnection = activeTransport == .multipeer
            && connectionState == .connected
        cancelManualConnection(updatePublicState: false)
        if !preservesNearbyConnection {
            suspendNearbyConnectionsForManualTransport()
            session.disconnect()
            activeTransport = .manualIP
            lastDisconnectWasUserInitiated = false
            connectionState = .connecting
            connectedPeerName = nil
            remoteCapabilities = nil
            macDestinationStatus = nil
        }
        lastError = nil

        let privateKey = Curve25519.KeyAgreement.PrivateKey()
        manualClientPrivateKey = privateKey
        manualClientNonce = ManualIPSyncSecurity.randomNonce()
        manualClientAuthentication = authentication
        manualClientHost = trimmedHost
        manualClientPort = port

        let connection = NWConnection(
            host: NWEndpoint.Host(trimmedHost),
            port: endpointPort,
            using: .tcp
        )
        manualConnection = connection
        manualReceiveBuffer.removeAll(keepingCapacity: false)
        connection.stateUpdateHandler = { [weak self] state in
            guard let strongSelf = self else { return }
            Task { @MainActor in
                strongSelf.handleManualClientStateUpdate(state, connection: connection)
            }
        }
        startManualReceiveLoop(on: connection)
        connection.start(queue: .main)
    }

    private func handleManualClientStateUpdate(_ state: NWConnection.State, connection: NWConnection) {
        guard isCurrentManualConnection(connection) else { return }
        switch state {
        case .ready:
            sendManualPairingRequest(on: connection)
        case .waiting(let error):
            lastError = "Waiting for manual IP connection: \(error.localizedDescription)"
        case .failed(let error):
            lastError = "Manual IP connection failed: \(error.localizedDescription)"
            handleManualConnectionEnded(errorMessage: error.localizedDescription)
        case .cancelled:
            handleManualConnectionEnded(errorMessage: nil)
        default:
            break
        }
    }

    private func sendManualPairingRequest(on connection: NWConnection) {
        guard let privateKey = manualClientPrivateKey,
              let clientNonce = manualClientNonce,
              let authentication = manualClientAuthentication else {
            connection.cancel()
            return
        }
        let publicKey = privateKey.publicKey.rawRepresentation
        let codeVerifier: Data
        let trustedVerifier: Data?
        switch authentication {
        case .pairingCode(let pairingCode):
            codeVerifier = ManualIPSyncSecurity.pairingVerifier(
                pairingCode: pairingCode,
                clientPublicKey: publicKey,
                clientNonce: clientNonce
            )
            trustedVerifier = nil
        case .trustedMac(let trustedMac):
            codeVerifier = Data()
            trustedVerifier = ManualIPSyncSecurity.trustedClientVerifier(
                reconnectSecret: trustedMac.reconnectSecret,
                clientInstallationID: installationID,
                clientPublicKey: publicKey,
                clientNonce: clientNonce
            )
        }
        let request = ManualIPPairingRequest(
            deviceName: myPeerID.displayName,
            clientPublicKey: publicKey,
            clientNonce: clientNonce,
            codeVerifier: codeVerifier,
            clientInstallationID: installationID,
            trustedVerifier: trustedVerifier
        )
        do {
            try sendManualPacket(.pairingRequest(request), on: connection)
        } catch {
            lastError = "Manual IP pairing failed: \(error.localizedDescription)"
            connection.cancel()
        }
    }

    private func handleManualPairingResponse(_ response: ManualIPPairingResponse, connection: NWConnection) {
        guard response.protocolVersion == ManualIPSyncSecurity.protocolVersion else {
            lastError = "Manual IP protocol version is incompatible."
            connection.cancel()
            return
        }
        guard let privateKey = manualClientPrivateKey,
              let clientNonce = manualClientNonce,
              let authentication = manualClientAuthentication else {
            lastError = "Manual IP pairing state was lost."
            connection.cancel()
            return
        }
        do {
            let clientPublicKey = privateKey.publicKey.rawRepresentation
            let serverPublicKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: response.serverPublicKey)
            let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: serverPublicKey)
            let sessionKey = ManualIPSyncSecurity.sessionKey(
                sharedSecret: sharedSecret,
                clientNonce: clientNonce,
                serverNonce: response.serverNonce
            )

            switch authentication {
            case .pairingCode(let pairingCode):
                try saveTrustedMacIfProvided(
                    response: response,
                    pairingCode: pairingCode,
                    clientPublicKey: clientPublicKey,
                    clientNonce: clientNonce,
                    sessionKey: sessionKey
                )
            case .trustedMac(let trustedMac):
                try validateTrustedMacResponse(
                    response,
                    trustedMac: trustedMac,
                    clientPublicKey: clientPublicKey,
                    clientNonce: clientNonce
                )
                try updateTrustedMacEndpoint(trustedMac, response: response)
            }

            manualSessionKey = sessionKey
            verifiedManualInstallationID = response.macInstallationID
            completeManualPairing(peerName: response.macName)
        } catch {
            lastError = "Manual IP pairing failed: \(error.localizedDescription)"
            connection.cancel()
        }
    }

    private func saveTrustedMacIfProvided(
        response: ManualIPPairingResponse,
        pairingCode: String,
        clientPublicKey: Data,
        clientNonce: Data,
        sessionKey: SymmetricKey
    ) throws {
        // A v2 client must receive the authenticated durable response. Accepting
        // an unsigned v1-shaped response here would let an on-path peer strip the
        // proof fields and impersonate the Mac.
        guard let macInstallationID = response.macInstallationID,
              let authenticationVerifier = response.authenticationVerifier,
              let sealedReconnectSecret = response.sealedReconnectSecret,
              ManualIPSyncSecurity.pairingServerVerifierIsValid(
                authenticationVerifier,
                pairingCode: pairingCode,
                clientInstallationID: installationID,
                clientPublicKey: clientPublicKey,
                clientNonce: clientNonce,
                macInstallationID: macInstallationID,
                serverPublicKey: response.serverPublicKey,
                serverNonce: response.serverNonce,
                sealedReconnectSecret: sealedReconnectSecret
              ) else {
            throw ManualIPSyncError.invalidFrame
        }

        let reconnectSecret = try ManualIPSyncSecurity.open(sealedReconnectSecret, using: sessionKey)
        guard reconnectSecret.count == ManualIPSyncSecurity.reconnectSecretByteCount,
              let host = manualClientHost,
              let port = manualClientPort else {
            throw ManualIPSyncError.invalidFrame
        }
        manualIPTrustState.trustedMac = ManualIPTrustedMac(
            installationID: macInstallationID,
            displayName: response.macName,
            host: host,
            port: port,
            reconnectSecret: reconnectSecret,
            pairedAt: Date()
        )
        try manualIPTrustStore.saveState(manualIPTrustState)
        refreshSavedManualIPConnectionState()
    }

    private func validateTrustedMacResponse(
        _ response: ManualIPPairingResponse,
        trustedMac: ManualIPTrustedMac,
        clientPublicKey: Data,
        clientNonce: Data
    ) throws {
        guard let macInstallationID = response.macInstallationID,
              macInstallationID == trustedMac.installationID,
              let authenticationVerifier = response.authenticationVerifier,
              response.sealedReconnectSecret == nil,
              ManualIPSyncSecurity.trustedServerVerifierIsValid(
                authenticationVerifier,
                reconnectSecret: trustedMac.reconnectSecret,
                clientInstallationID: installationID,
                clientPublicKey: clientPublicKey,
                clientNonce: clientNonce,
                macInstallationID: macInstallationID,
                serverPublicKey: response.serverPublicKey,
                serverNonce: response.serverNonce
              ) else {
            throw ManualIPSyncError.notPaired
        }
    }

    private func updateTrustedMacEndpoint(
        _ trustedMac: ManualIPTrustedMac,
        response: ManualIPPairingResponse
    ) throws {
        guard let host = manualClientHost, let port = manualClientPort else { return }
        var updated = trustedMac
        updated.host = host
        updated.port = port
        manualIPTrustState.trustedMac = ManualIPTrustedMac(
            installationID: updated.installationID,
            displayName: response.macName,
            host: updated.host,
            port: updated.port,
            reconnectSecret: updated.reconnectSecret,
            pairedAt: updated.pairedAt
        )
        try manualIPTrustStore.saveState(manualIPTrustState)
        refreshSavedManualIPConnectionState()
    }
    #endif

    #if os(macOS)
    func setManualIPServerEnabled(_ enabled: Bool) {
        manualIPServerEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "manualIPServerEnabled")
        if enabled {
            startManualIPServer()
        } else {
            stopManualIPServer()
        }
    }

    func restoreManualIPServerIfNeeded() {
        refreshManualIPAddresses()
        if manualIPServerEnabled {
            startManualIPServer()
        }
    }

    func generateManualIPPairingCode() {
        manualIPPairingCode = ManualIPSyncSecurity.makePairingCode()
        manualIPPairingCodeExpiresAt = Date().addingTimeInterval(ManualIPSyncSecurity.pairingCodeLifetime)
    }

    func refreshManualIPAddresses() {
        manualIPAddresses = Self.currentManualIPAddresses()
    }

    func startManualIPServer() {
        guard manualListener == nil else {
            refreshManualIPAddresses()
            if manualIPPairingCode == nil { generateManualIPPairingCode() }
            return
        }
        refreshManualIPAddresses()
        if manualIPPairingCode == nil { generateManualIPPairingCode() }

        do {
            let parameters = NWParameters.tcp
            parameters.allowLocalEndpointReuse = true
            guard let port = NWEndpoint.Port(rawValue: Self.manualIPPort) else {
                lastError = "Invalid manual IP port."
                return
            }
            let listener = try NWListener(using: parameters, on: port)
            listener.newConnectionHandler = { [weak self] connection in
                guard let strongSelf = self else { return }
                Task { @MainActor in
                    strongSelf.acceptManualIPConnection(connection)
                }
            }
            listener.stateUpdateHandler = { [weak self] state in
                guard let strongSelf = self else { return }
                Task { @MainActor in
                    strongSelf.handleManualListenerStateUpdate(state)
                }
            }
            listener.start(queue: .main)
            manualListener = listener
        } catch {
            manualIPServerListening = false
            lastError = "Manual IP server failed to start: \(error.localizedDescription)"
        }
    }

    func stopManualIPServer() {
        manualListener?.cancel()
        manualListener = nil
        manualIPServerListening = false
        manualIPPairingCode = nil
        manualIPPairingCodeExpiresAt = nil
        cancelManualConnection(updatePublicState: true)
    }

    private func handleManualListenerStateUpdate(_ state: NWListener.State) {
        switch state {
        case .ready:
            manualIPServerListening = true
            lastError = nil
            refreshManualIPAddresses()
        case .failed(let error):
            manualIPServerListening = false
            lastError = "Manual IP server failed: \(error.localizedDescription)"
            manualListener?.cancel()
            manualListener = nil
        case .cancelled:
            manualIPServerListening = false
        default:
            break
        }
    }

    private func acceptManualIPConnection(_ connection: NWConnection) {
        guard manualConnection == nil else {
            logger.info("Rejecting additional manual IP connection while one is active")
            connection.cancel()
            return
        }
        manualConnection = connection
        manualReceiveBuffer.removeAll(keepingCapacity: false)
        manualSessionKey = nil
        manualConnectionHasPaired = false
        verifiedManualInstallationID = nil
        connection.stateUpdateHandler = { [weak self] state in
            guard let strongSelf = self else { return }
            Task { @MainActor in
                strongSelf.handleManualServerConnectionStateUpdate(state, connection: connection)
            }
        }
        startManualReceiveLoop(on: connection)
        connection.start(queue: .main)
        manualPairingTimeoutTask?.cancel()
        manualPairingTimeoutTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 15_000_000_000)
            guard !Task.isCancelled, let self,
                  self.isCurrentManualConnection(connection),
                  !self.manualConnectionHasPaired else { return }
            self.logger.info("Closing unauthenticated manual IP connection after pairing timeout")
            connection.cancel()
        }
    }

    private func handleManualServerConnectionStateUpdate(_ state: NWConnection.State, connection: NWConnection) {
        guard isCurrentManualConnection(connection) else { return }
        switch state {
        case .failed(let error):
            lastError = "Manual IP connection failed: \(error.localizedDescription)"
            handleManualConnectionEnded(errorMessage: error.localizedDescription)
        case .cancelled:
            handleManualConnectionEnded(errorMessage: nil)
        default:
            break
        }
    }

    private func handleManualPairingRequest(_ request: ManualIPPairingRequest, connection: NWConnection) {
        guard !isSyncing else {
            rejectManualPairing(
                "Wait for the active nearby transfer to finish before switching connections.",
                connection: connection
            )
            return
        }

        enum Authentication {
            case pairingCode(String)
            case trustedClient(ManualIPTrustedClient)
        }

        let supportedVersions = [
            ManualIPSyncSecurity.legacyProtocolVersion,
            ManualIPSyncSecurity.protocolVersion
        ]
        guard supportedVersions.contains(request.protocolVersion) else {
            rejectManualPairing("Manual IP protocol version is incompatible.", connection: connection)
            return
        }

        let authentication: Authentication
        if let clientInstallationID = request.clientInstallationID,
           let trustedVerifier = request.trustedVerifier {
            guard request.protocolVersion == ManualIPSyncSecurity.protocolVersion else {
                rejectManualPairing("Saved connections require a newer Health.md version.", connection: connection)
                return
            }
            guard let trustedClient = manualIPTrustState.trustedClient(installationID: clientInstallationID),
                  ManualIPSyncSecurity.trustedClientVerifierIsValid(
                    trustedVerifier,
                    reconnectSecret: trustedClient.reconnectSecret,
                    clientInstallationID: clientInstallationID,
                    clientPublicKey: request.clientPublicKey,
                    clientNonce: request.clientNonce
                  ) else {
                rejectManualPairing("Saved connection is no longer trusted. Generate a new pairing code on your Mac.", connection: connection)
                return
            }
            authentication = .trustedClient(trustedClient)
        } else {
            guard let pairingCode = manualIPPairingCode,
                  let expiresAt = manualIPPairingCodeExpiresAt,
                  expiresAt > Date() else {
                rejectManualPairing("Pairing code expired. Generate a new code on your Mac.", connection: connection)
                return
            }
            guard ManualIPSyncSecurity.pairingVerifierIsValid(
                request.codeVerifier,
                pairingCode: pairingCode,
                clientPublicKey: request.clientPublicKey,
                clientNonce: request.clientNonce
            ) else {
                rejectManualPairing("Pairing code is incorrect.", connection: connection)
                return
            }
            authentication = .pairingCode(pairingCode)
        }

        do {
            let clientPublicKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: request.clientPublicKey)
            let privateKey = Curve25519.KeyAgreement.PrivateKey()
            let serverPublicKey = privateKey.publicKey.rawRepresentation
            let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: clientPublicKey)
            let serverNonce = ManualIPSyncSecurity.randomNonce()
            let sessionKey = ManualIPSyncSecurity.sessionKey(
                sharedSecret: sharedSecret,
                clientNonce: request.clientNonce,
                serverNonce: serverNonce
            )
            let response: ManualIPPairingResponse

            switch authentication {
            case .trustedClient(var trustedClient):
                let verifier = ManualIPSyncSecurity.trustedServerVerifier(
                    reconnectSecret: trustedClient.reconnectSecret,
                    clientInstallationID: trustedClient.installationID,
                    clientPublicKey: request.clientPublicKey,
                    clientNonce: request.clientNonce,
                    macInstallationID: installationID,
                    serverPublicKey: serverPublicKey,
                    serverNonce: serverNonce
                )
                trustedClient.displayName = request.deviceName
                trustedClient.lastConnectedAt = Date()
                manualIPTrustState.saveTrustedClient(trustedClient)
                try manualIPTrustStore.saveState(manualIPTrustState)
                response = ManualIPPairingResponse(
                    macName: myPeerID.displayName,
                    serverPublicKey: serverPublicKey,
                    serverNonce: serverNonce,
                    macInstallationID: installationID,
                    authenticationVerifier: verifier
                )

            case .pairingCode(let pairingCode):
                if request.protocolVersion == ManualIPSyncSecurity.protocolVersion,
                   let clientInstallationID = request.clientInstallationID {
                    let reconnectSecret = ManualIPSyncSecurity.randomNonce(
                        byteCount: ManualIPSyncSecurity.reconnectSecretByteCount
                    )
                    let sealedReconnectSecret = try ManualIPSyncSecurity.seal(
                        reconnectSecret,
                        using: sessionKey
                    )
                    let verifier = ManualIPSyncSecurity.pairingServerVerifier(
                        pairingCode: pairingCode,
                        clientInstallationID: clientInstallationID,
                        clientPublicKey: request.clientPublicKey,
                        clientNonce: request.clientNonce,
                        macInstallationID: installationID,
                        serverPublicKey: serverPublicKey,
                        serverNonce: serverNonce,
                        sealedReconnectSecret: sealedReconnectSecret
                    )
                    manualIPTrustState.saveTrustedClient(ManualIPTrustedClient(
                        installationID: clientInstallationID,
                        displayName: request.deviceName,
                        reconnectSecret: reconnectSecret,
                        pairedAt: Date(),
                        lastConnectedAt: Date()
                    ))
                    try manualIPTrustStore.saveState(manualIPTrustState)
                    response = ManualIPPairingResponse(
                        macName: myPeerID.displayName,
                        serverPublicKey: serverPublicKey,
                        serverNonce: serverNonce,
                        macInstallationID: installationID,
                        authenticationVerifier: verifier,
                        sealedReconnectSecret: sealedReconnectSecret
                    )
                } else {
                    // Legacy iPhones still receive the original one-session response.
                    response = ManualIPPairingResponse(
                        protocolVersion: request.protocolVersion,
                        macName: myPeerID.displayName,
                        serverPublicKey: serverPublicKey,
                        serverNonce: serverNonce
                    )
                }
                manualIPPairingCode = nil
                manualIPPairingCodeExpiresAt = nil
            }

            manualServerPrivateKey = privateKey
            manualSessionKey = sessionKey
            verifiedManualInstallationID = request.protocolVersion == ManualIPSyncSecurity.protocolVersion
                ? request.clientInstallationID : nil
            try sendManualPacket(.pairingResponse(response), on: connection)
            completeManualPairing(peerName: request.deviceName)
        } catch {
            rejectManualPairing("Pairing failed: \(error.localizedDescription)", connection: connection)
        }
    }

    private func rejectManualPairing(_ reason: String, connection: NWConnection) {
        lastError = reason
        try? sendManualPacket(.pairingRejected(ManualIPPairingRejected(reason: reason)), on: connection)
        connection.cancel()
    }

    private static func currentManualIPAddresses() -> [ManualIPNetworkAddress] {
        var results: [ManualIPNetworkAddress] = []
        var interfaces: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&interfaces) == 0, let firstInterface = interfaces else { return [] }
        defer { freeifaddrs(interfaces) }

        var pointer: UnsafeMutablePointer<ifaddrs>? = firstInterface
        while let current = pointer {
            defer { pointer = current.pointee.ifa_next }
            let interface = current.pointee
            guard let addressPointer = interface.ifa_addr,
                  addressPointer.pointee.sa_family == UInt8(AF_INET) else { continue }

            var address = sockaddr_in()
            memcpy(&address, addressPointer, MemoryLayout<sockaddr_in>.size)
            let rawAddress = UInt32(bigEndian: address.sin_addr.s_addr)
            let firstOctet = (rawAddress >> 24) & 0xff
            let secondOctet = (rawAddress >> 16) & 0xff
            guard firstOctet != 127, firstOctet != 169 else { continue }

            var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
            var sinAddress = address.sin_addr
            guard inet_ntop(AF_INET, &sinAddress, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil else { continue }
            let ipAddress = String(cString: buffer)
            let interfaceName = String(cString: interface.ifa_name)
            let isLikelyTailscale = firstOctet == 100 && (64...127).contains(Int(secondOctet))
            let candidate = ManualIPNetworkAddress(
                interfaceName: interfaceName,
                address: ipAddress,
                isLikelyTailscale: isLikelyTailscale
            )
            if !results.contains(candidate) {
                results.append(candidate)
            }
        }

        return results.sorted { lhs, rhs in
            if lhs.isLikelyTailscale != rhs.isLikelyTailscale {
                return lhs.isLikelyTailscale && !rhs.isLikelyTailscale
            }
            return lhs.address < rhs.address
        }
    }
    #endif
}

// MARK: - MCSessionDelegate

extension SyncService: MCSessionDelegate {

    nonisolated func session(_ session: MCSession, peer peerID: MCPeerID, didChange state: MCSessionState) {
        let peerName = peerID.displayName
        Task { @MainActor in
            // A session retired by refreshNearbyIdentityIfIdle() must not drive state.
            guard session === self.session else { return }
            if self.activeTransport == .manualIP {
                return
            }
            switch state {
            case .notConnected:
                if self.nearbyAuthentication?.peerID.isEqual(peerID) == true
                    || self.authenticatedMultipeerPeerID?.isEqual(peerID) == true {
                    self.resetNearbyAuthentication()
                }
                let activePeerMatches = self.connectedMultipeerPeerID?.isEqual(peerID) == true
                let pendingPeerMatches = self.nearbyAttemptPlanner.pendingPeer?.isEqual(peerID) == true
                let advertiserAttemptFailed = self.browser == nil
                    && self.connectedMultipeerPeerID == nil
                    && self.connectionState == .connecting

                if let activePeer = self.connectedMultipeerPeerID,
                   !activePeer.isEqual(peerID) {
                    self.logger.info("Ignoring disconnect for non-current peer: \(peerName)")
                    return
                }
                if let pendingPeer = self.nearbyAttemptPlanner.pendingPeer,
                   !pendingPeer.isEqual(peerID),
                   !activePeerMatches {
                    self.logger.info("Ignoring delayed disconnect for earlier peer: \(peerName)")
                    return
                }
                guard activePeerMatches || pendingPeerMatches || advertiserAttemptFailed else {
                    self.logger.info("Ignoring unrelated disconnect for: \(peerName)")
                    return
                }

                let remainingPeers = session.connectedPeers.filter { !$0.isEqual(peerID) }
                if activePeerMatches, !remainingPeers.isEmpty {
                    // Never migrate an in-flight durable transfer to a peer that
                    // did not receive its start frame.
                    self.logger.warning("Active peer disconnected; closing \(remainingPeers.count) additional peer connection(s)")
                    session.disconnect()
                }

                self.logger.info("Peer disconnected: \(peerName)")
                self.nearbyInvitationTimeoutTask?.cancel()
                self.nearbyInvitationTimeoutTask = nil
                if pendingPeerMatches {
                    _ = self.nearbyAttemptPlanner.abandonPending(peerID)
                } else if activePeerMatches {
                    // Recorded as attempted so another nearby iPhone goes first; the
                    // replacement browser below picks the next candidate.
                    self.nearbyAttemptPlanner.activePeerDisconnected(peerID)
                }

                self.stopConnectionHeartbeat()
                self.connectedMultipeerPeerID = nil
                self.connectionState = .disconnected
                self.connectedPeerName = nil
                self.remoteCapabilities = nil
                self.macDestinationStatus = nil
                self.latestMacExportMessage = nil
                self.activeMacExportProgress = nil
                self.lastMacExportResult = nil
                self.lastMacExportFailure = nil
                self.cancelAllMacExportStreamAckWaiters()
                self.cancelAllConnectedTransferWaiters()
                self.cancelAllConnectedCorpusWaiters()
                if self.isSyncing {
                    self.logger.warning("Peer disconnected during active sync — cleaning up")
                    self.isSyncing = false
                }

                guard self.nearbyAutomaticConnectionsEnabled,
                      self.browser != nil,
                      pendingPeerMatches || activePeerMatches else { return }
                self.recycleNearbyBrowser(
                    reason: pendingPeerMatches ? "failed invitation" : "peer disconnected"
                )
            case .connecting:
                if !session.connectedPeers.isEmpty {
                    self.logger.info("Peer connecting: \(peerName); keeping existing connected peer")
                    return
                }
                if self.browser != nil {
                    guard self.nearbyAttemptPlanner.pendingPeer?.isEqual(peerID) == true else {
                        self.logger.info("Ignoring delayed connecting state for: \(peerName)")
                        session.cancelConnectPeer(peerID)
                        return
                    }
                }
                self.logger.info("Connecting to: \(peerName)")
                self.stopConnectionHeartbeat()
                self.activeTransport = .multipeer
                self.connectedMultipeerPeerID = nil
                self.connectionState = .connecting
                self.connectedPeerName = nil
                self.remoteCapabilities = nil
                self.macDestinationStatus = nil
            case .connected:
                if let currentPeer = self.connectedMultipeerPeerID ?? self.nearbyAuthentication?.peerID,
                   !currentPeer.isEqual(peerID) {
                    // MCSession has no per-peer disconnect. Leaving an additional
                    // peer attached destabilizes heartbeat and durable transfers.
                    self.logger.warning(
                        "Additional peer \(peerName) connected while \(currentPeer.displayName) is active; resetting session"
                    )
                    session.disconnect()
                    return
                }
                if self.browser != nil,
                   self.connectedMultipeerPeerID == nil,
                   self.nearbyAttemptPlanner.pendingPeer?.isEqual(peerID) != true {
                    self.logger.warning("Rejecting delayed connection from non-pending peer: \(peerName)")
                    session.disconnect()
                    return
                }
                self.logger.info("Transport connected to: \(peerName); authenticating")
                self.activeTransport = .multipeer
                self.beginNearbyAuthentication(with: peerID)
            @unknown default:
                self.logger.warning("Unknown session state for: \(peerName)")
            }
        }
    }

    nonisolated func session(_ session: MCSession, didReceive data: Data, fromPeer peerID: MCPeerID) {
        let sequence = inboundSequenceAllocator.allocate()
        Task { @MainActor in
            self.enqueueMultipeerData(data, from: peerID, sequence: sequence)
        }
    }

    nonisolated func session(_ session: MCSession, didReceive stream: InputStream, withName streamName: String, fromPeer peerID: MCPeerID) {
        // Not used — we use data messages and resource transfers
    }

    nonisolated func session(_ session: MCSession, didStartReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, with progress: Progress) {
        Task { @MainActor in
            self.logger.info("Receiving resource: \(resourceName) from \(peerID.displayName)")
        }
    }

    nonisolated func session(_ session: MCSession, didFinishReceivingResourceWithName resourceName: String, fromPeer peerID: MCPeerID, at localURL: URL?, withError error: Error?) {
        guard let localURL, error == nil else {
            Task { @MainActor in
                self.logger.error("Resource receive failed: \(error?.localizedDescription ?? "unknown")")
                self.lastError = "Receive failed: \(error?.localizedDescription ?? "unknown")"
            }
            return
        }

        do {
            let data = try Data(contentsOf: localURL)
            try? FileManager.default.removeItem(at: localURL)
            let sequence = inboundSequenceAllocator.allocate()
            Task { @MainActor in
                self.enqueueMultipeerData(data, from: peerID, sequence: sequence)
            }
        } catch {
            Task { @MainActor in
                self.logger.error("Failed to read received resource: \(error.localizedDescription)")
                self.lastError = "Read error: \(error.localizedDescription)"
            }
        }
    }
}

// MARK: - MCNearbyServiceAdvertiserDelegate (iOS)

extension SyncService: MCNearbyServiceAdvertiserDelegate {

    nonisolated func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peerID: MCPeerID, withContext context: Data?, invitationHandler: @escaping (Bool, MCSession?) -> Void) {
        // Accept only to run the application-layer handshake, and only once this device has
        // been paired. Nothing is handled from the peer until it proves the pairing secret.
        Task { @MainActor in
            DiagnosticRecorder.shared.record(.invitationReceived, fields: DiagnosticRecorder.shared.peerFields(peerID.displayName))
            guard self.hasNearbyPairing else {
                self.logger.warning("Declining nearby invitation: this device is not paired")
                self.recordLastError(Self.nearbyPairingRequiredMessage)
                invitationHandler(false, nil)
                return
            }
            self.logger.info("Received invitation from: \(peerID.displayName) — accepting to authenticate")
            invitationHandler(true, self.session)
        }
    }

    nonisolated func advertiser(_ advertiser: MCNearbyServiceAdvertiser, didNotStartAdvertisingPeer error: Error) {
        Task { @MainActor in
            DiagnosticRecorder.shared.record(.transportError, fields: DiagnosticRecorder.errorFields(error))
            self.logger.error("Failed to start advertising: \(error.localizedDescription)")
            self.lastError = "Advertising failed: \(error.localizedDescription)"
        }
    }
}

// MARK: - MCNearbyServiceBrowserDelegate (macOS)

extension SyncService: MCNearbyServiceBrowserDelegate {

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, foundPeer peerID: MCPeerID, withDiscoveryInfo info: [String: String]?) {
        Task { @MainActor in
            guard self.browser === browser else { return }
            self.handleNearbyPeerDiscovered(peerID)
        }
    }

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, lostPeer peerID: MCPeerID) {
        Task { @MainActor in
            guard self.browser === browser else { return }
            self.handleNearbyPeerLost(peerID)
        }
    }

    nonisolated func browser(_ browser: MCNearbyServiceBrowser, didNotStartBrowsingForPeers error: Error) {
        Task { @MainActor in
            guard self.browser === browser else { return }
            DiagnosticRecorder.shared.record(.transportError, fields: DiagnosticRecorder.errorFields(error))
            self.logger.error("Failed to start browsing: \(error.localizedDescription)")
            self.nearbyAutomaticConnectionsEnabled = false
            self.cancelPendingNearbyInvitation()
            self.cancelNearbyConnectionTasks()
            self.lastError = "Browsing failed: \(error.localizedDescription)"
        }
    }
}
