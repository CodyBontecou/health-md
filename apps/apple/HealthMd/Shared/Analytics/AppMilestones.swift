import Combine
import Foundation
import os
#if os(iOS)
import UIKit
#endif

// Anonymous onboarding milestones (docs/analytics/app-milestones.md).
//
// The iOS/iPadOS app records at most one count per milestone name/label pair per
// install and sends them, without any identifier, to healthmd.app. Only the
// `HealthMd` iOS app activates the recorder: the macOS app, the watch app, widgets
// and Shortcuts never send. Debug, UI-test, unit-test and marketing-capture runs
// log the batch instead of posting it.

// MARK: - Contract

/// A milestone name from the contract table. The raw value is the wire name.
nonisolated enum AppMilestoneName: String, CaseIterable, Codable, Sendable {
    case onboardingStep = "onboarding_step"
    case healthAccess = "health_access"
    case destination
    case firstNote = "first_note"
    case firstNoteResult = "first_note_result"
    case dailyOffer = "daily_offer"
    case dailyOfferStuck = "daily_offer_stuck"
    case purchaseTap = "purchase_tap"
    case purchaseDone = "purchase_done"
    case onboardingDone = "onboarding_done"
    case paywallView = "paywall_view"
    case paywallTap = "paywall_tap"
    case firstExport = "first_export"

    /// The labels the contract allows for this name. The server drops anything
    /// else, so the app never queues it.
    var allowedLabels: Set<String> {
        switch self {
        case .onboardingStep: return ["welcome", "packs", "health", "folder", "first_note", "daily"]
        // `partial` is Android-only: HealthKit hides read grants (see AppMilestoneLabels.healthAccess).
        case .healthAccess: return ["granted", "partial", "denied", "skipped"]
        case .destination: return ["folder", "api", "drive", "skipped"]
        case .firstNote: return ["real", "sample_no_data", "sample_no_access"]
        case .firstNoteResult: return ["saved", "skipped"]
        case .dailyOffer: return ["trial", "subscribe", "loading", "billing_unavailable", "enable"]
        case .dailyOfferStuck: return ["loading"]
        case .purchaseTap, .purchaseDone: return ["trial", "subscribe", "lifetime"]
        case .onboardingDone: return ["scheduled", "manual"]
        case .paywallView: return ["export", "schedule", "settings", "upgrade_prompt", "other"]
        case .paywallTap:
            return ["weekly", "yearly", "lifetime", "family_weekly", "family_yearly", "family_lifetime", "family_upgrade"]
        case .firstExport: return [""]
        }
    }
}

/// One milestone on the wire: exactly `name` and `label`.
nonisolated struct AppMilestoneEvent: Codable, Hashable, Sendable {
    let name: String
    let label: String

    init(_ name: AppMilestoneName, _ label: String = "") {
        self.name = name.rawValue
        self.label = label
    }

    init(name: String, label: String) {
        self.name = name
        self.label = label
    }

    /// The once-per-install key.
    var key: String { "\(name)|\(label)" }

    var isAllowed: Bool {
        guard let known = AppMilestoneName(rawValue: name) else { return false }
        return known.allowedLabels.contains(label)
    }
}

/// The POST body. Only these four keys are ever sent.
nonisolated struct AppMilestonePayload: Codable, Equatable, Sendable {
    let consent: String
    let platform: String
    let version: String
    let events: [AppMilestoneEvent]
}

/// Label mappings shared by the onboarding and paywall call sites.
nonisolated enum AppMilestoneLabels {
    /// HealthKit never reveals which read types were granted, so iOS cannot tell
    /// granted from denied after the sheet. A request that completed counts as
    /// `granted`; `denied` means the request itself failed or Health is
    /// unavailable on the device. iOS never sends `partial`.
    static func healthAccess(requestCompleted: Bool) -> String {
        requestCompleted ? "granted" : "denied"
    }

    static func onboardingStep(_ step: OnboardingStepLabel) -> String { step.rawValue }

    /// What "Make it daily?" offers, in priority order.
    static func dailyOffer(
        fullAccess: Bool,
        billingUnavailable: Bool,
        hasStorePrice: Bool,
        trialEligible: Bool
    ) -> String {
        if fullAccess { return "enable" }
        if billingUnavailable { return "billing_unavailable" }
        if !hasStorePrice { return "loading" }
        return trialEligible ? "trial" : "subscribe"
    }

    /// The onboarding purchase button: Lifetime when chosen, otherwise the yearly
    /// trial (or subscription when the trial is not offered).
    static func onboardingPurchase(buysLifetime: Bool, trialEligible: Bool) -> String {
        if buysLifetime { return "lifetime" }
        return trialEligible ? "trial" : "subscribe"
    }

    static func paywallView(_ context: PaywallContext) -> String {
        switch context {
        case .export, .exportQuota: return "export"
        case .schedule: return "schedule"
        case .settings: return "settings"
        case .upgradePrompt: return "upgrade_prompt"
        case .onboarding, .shortcut, .macTarget, .restore: return "other"
        }
    }

    static func paywallTap(_ option: HealthMdPurchaseOption) -> String {
        switch option {
        case .weekly: return "weekly"
        case .yearly: return "yearly"
        case .individual: return "lifetime"
        case .family: return "family_lifetime"
        case .familyUpgrade: return "family_upgrade"
        case .familyWeekly: return "family_weekly"
        case .familyYearly: return "family_yearly"
        }
    }

    /// The marketing version, or nil when it has any suffix (`-e2e`, `-debug`, …).
    static func sendableVersion(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let pattern = #"^\d{1,3}\.\d{1,3}(\.\d{1,3})?$"#
        return raw.range(of: pattern, options: .regularExpression) != nil ? raw : nil
    }
}

/// Onboarding step wire labels (independent of the view's enum ordering).
nonisolated enum OnboardingStepLabel: String, Sendable {
    case welcome, packs, health, folder
    case firstNote = "first_note"
    case daily
}

// MARK: - Consent

/// The website's region rule from `GET https://healthmd.app/_i/region`.
nonisolated enum AppMilestoneRegionRule: String, Codable, Sendable {
    case optIn = "opt-in"
    case optOut = "opt-out"

    /// Parses `{ "rule": "opt-in" | "opt-out" }`.
    static func parse(_ data: Data) -> AppMilestoneRegionRule? {
        struct Body: Decodable { let rule: String }
        guard let body = try? JSONDecoder().decode(Body.self, from: data) else { return nil }
        return AppMilestoneRegionRule(rawValue: body.rule)
    }
}

/// The user's own choice. `undecided` follows the region rule.
nonisolated enum AppMilestoneChoice: String, Codable, Sendable {
    case undecided
    case allowed
    case declined
}

/// What the Welcome step shows about sharing.
nonisolated enum AppMilestoneWelcomePresentation: Equatable, Sendable {
    /// Region unknown yet (lookup in flight) or the user already decided.
    case none
    /// Opt-out region, on by default: one muted line.
    case notice
    /// Opt-in region, no decision yet: Allow / No thanks.
    case prompt
}

nonisolated enum AppMilestoneConsent {
    /// The `consent` value to send, or nil when sharing is off. An unknown region
    /// (`rule == nil`) is treated as opt-in.
    static func basis(rule: AppMilestoneRegionRule?, choice: AppMilestoneChoice) -> String? {
        switch choice {
        case .allowed: return "explicit"
        case .declined: return nil
        case .undecided: return rule == .optOut ? "default" : nil
        }
    }

    static func welcome(
        rule: AppMilestoneRegionRule?,
        regionResolved: Bool,
        choice: AppMilestoneChoice
    ) -> AppMilestoneWelcomePresentation {
        guard regionResolved, choice == .undecided else { return .none }
        return rule == .optOut ? .notice : .prompt
    }
}

// MARK: - Persistence

/// Install-local state. Stored in a file excluded from backups, never in
/// UserDefaults or iCloud key-value storage.
nonisolated struct AppMilestoneState: Codable, Equatable, Sendable {
    var regionRule: AppMilestoneRegionRule?
    var choice: AppMilestoneChoice = .undecided
    var recorded: Set<String> = []
    var queue: [AppMilestoneEvent] = []
}

protocol AppMilestoneStateStore {
    func load() -> AppMilestoneState
    func save(_ state: AppMilestoneState)
}

/// `Application Support/AppMilestones/state.json`, excluded from iCloud/iTunes
/// backups (and therefore from device-to-device transfer).
final class FileAppMilestoneStateStore: AppMilestoneStateStore {
    let fileURL: URL

    init(directory: URL) {
        self.fileURL = directory.appendingPathComponent("state.json")
    }

    static func live() -> FileAppMilestoneStateStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return FileAppMilestoneStateStore(directory: base.appendingPathComponent("AppMilestones", isDirectory: true))
    }

    func load() -> AppMilestoneState {
        guard let data = try? Data(contentsOf: fileURL),
              let state = try? JSONDecoder().decode(AppMilestoneState.self, from: data) else {
            return AppMilestoneState()
        }
        return state
    }

    func save(_ state: AppMilestoneState) {
        let directory = fileURL.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var dir = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
            let data = try JSONEncoder().encode(state)
            try data.write(to: fileURL, options: .atomic)
            var file = fileURL
            try? file.setResourceValues(values)
        } catch {
            AppMilestoneRecorder.logger.error("Could not save milestone state")
        }
    }
}

final class InMemoryAppMilestoneStateStore: AppMilestoneStateStore {
    var state: AppMilestoneState
    init(_ state: AppMilestoneState = AppMilestoneState()) { self.state = state }
    func load() -> AppMilestoneState { state }
    func save(_ state: AppMilestoneState) { self.state = state }
}

// MARK: - Network

/// Sends one batch and returns the HTTP status, or nil when no response arrived.
typealias AppMilestoneSender = (Data) async -> Int?
/// Returns the region rule, or nil when the lookup failed.
typealias AppMilestoneRegionLookup = () async -> AppMilestoneRegionRule?

nonisolated enum AppMilestoneNetwork {
    static let eventsURL = URL(string: "https://healthmd.app/_i/v1/app-events")!
    static let regionURL = URL(string: "https://healthmd.app/_i/region")!

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        return URLSession(configuration: configuration)
    }()

    static func send(_ body: Data) async -> Int? {
        var request = URLRequest(url: eventsURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        guard let (_, response) = try? await session.data(for: request) else { return nil }
        return (response as? HTTPURLResponse)?.statusCode
    }

    static func region() async -> AppMilestoneRegionRule? {
        guard let (data, response) = try? await session.data(from: regionURL),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return AppMilestoneRegionRule.parse(data)
    }
}

// MARK: - Recorder

@MainActor
final class AppMilestoneRecorder: ObservableObject {
    nonisolated static let logger = Logger(subsystem: "com.codybontecou.healthmd", category: "AppMilestones")
    static let queueLimit = 50
    static let batchLimit = 20

    enum Delivery: Equatable {
        /// POST to healthmd.app.
        case production
        /// Log the batch (os.Logger) and clear it; never touches the network.
        case logOnly
        /// Inactive platform or process: record and send nothing.
        case disabled
    }

    static let shared = AppMilestoneRecorder.live()

    @Published private(set) var regionRule: AppMilestoneRegionRule?
    @Published private(set) var regionResolved = false
    @Published private(set) var choice: AppMilestoneChoice = .undecided

    let delivery: Delivery
    let platform = "ios"
    private let version: String?
    private let store: AppMilestoneStateStore
    private let sender: AppMilestoneSender
    private let regionLookup: AppMilestoneRegionLookup?
    /// Forces the region rule without a lookup (QA). Not persisted.
    private let regionOverride: AppMilestoneRegionRule?
    private var state: AppMilestoneState
    /// Milestones reached while the region lookup is in flight. Kept in memory
    /// only; queued if the region turns out to be opt-out, otherwise dropped.
    private var awaitingRegion: [AppMilestoneEvent] = []
    private var started = false
    private var isFlushing = false
    /// Last batch handed to the log in `.logOnly` delivery (QA/test inspection).
    private(set) var lastLoggedPayload: AppMilestonePayload?

    init(
        delivery: Delivery,
        version: String?,
        store: AppMilestoneStateStore,
        sender: @escaping AppMilestoneSender = { _ in nil },
        regionLookup: AppMilestoneRegionLookup? = nil,
        regionOverride: AppMilestoneRegionRule? = nil
    ) {
        self.delivery = delivery
        self.version = AppMilestoneLabels.sendableVersion(version)
        self.store = store
        self.sender = sender
        self.regionLookup = regionLookup
        self.regionOverride = regionOverride
        self.state = delivery == .disabled ? AppMilestoneState() : store.load()
        self.choice = state.choice
        if let regionOverride {
            regionRule = regionOverride
            regionResolved = true
        } else if let cached = state.regionRule {
            regionRule = cached
            regionResolved = true
        }
    }

    private static func live() -> AppMilestoneRecorder {
        #if os(iOS)
        let rawVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        if TestMode.isUnitTesting {
            return AppMilestoneRecorder(delivery: .disabled, version: rawVersion, store: InMemoryAppMilestoneStateStore())
        }
        var production = true
        var capture = false
        #if DEBUG
        production = false
        capture = MarketingCapture.isActive || MarketingCapture.isIAPReviewActive
        #endif
        if TestMode.isUITesting { production = false }
        let override = TestMode.analyticsRegionOverride
        // UI-test and marketing-capture launches never look up the region: without
        // the override, sharing stays undecided and Welcome shows nothing, so other
        // journeys and screenshots are unchanged.
        var lookup: AppMilestoneRegionLookup?
        if !(TestMode.isUITesting || capture) {
            lookup = { () async -> AppMilestoneRegionRule? in await AppMilestoneNetwork.region() }
        }
        let delivery: AppMilestoneRecorder.Delivery = production ? .production : .logOnly
        let store: AppMilestoneStateStore
        if TestMode.isUITesting {
            store = InMemoryAppMilestoneStateStore()
        } else {
            store = FileAppMilestoneStateStore.live()
        }
        return AppMilestoneRecorder(
            delivery: delivery,
            version: rawVersion,
            // UI-test launches start undecided every time and leave no state behind.
            store: store,
            sender: { await AppMilestoneNetwork.send($0) },
            regionLookup: lookup,
            regionOverride: override
        )
        #else
        return AppMilestoneRecorder(delivery: .disabled, version: nil, store: InMemoryAppMilestoneStateStore())
        #endif
    }

    // MARK: State

    /// The `consent` value for the next batch; nil when sharing is off.
    var consentBasis: String? {
        AppMilestoneConsent.basis(rule: regionRule, choice: choice)
    }

    var isSharing: Bool { consentBasis != nil }

    var welcomePresentation: AppMilestoneWelcomePresentation {
        guard delivery != .disabled else { return .none }
        return AppMilestoneConsent.welcome(rule: regionRule, regionResolved: regionResolved, choice: choice)
    }

    var pendingEvents: [AppMilestoneEvent] { state.queue }
    var recordedKeys: Set<String> { state.recorded }

    // MARK: Lifecycle

    /// Once per launch, from the first foreground scene: resolves the region,
    /// then sends what an earlier session left queued.
    func start() async {
        guard delivery != .disabled, !started else { return }
        started = true
        await resolveRegionIfNeeded()
        await flush()
    }

    func resolveRegionIfNeeded() async {
        // Without a lookup (UI tests, marketing capture) the region stays unknown:
        // Welcome shows nothing and an undecided user records nothing.
        guard !regionResolved, let regionLookup else { return }
        let rule = await regionLookup()
        if let rule {
            state.regionRule = rule
            persist()
        }
        // A failed lookup is not cached (asked again next launch) and counts as opt-in.
        regionRule = rule
        regionResolved = true
        let held = awaitingRegion
        awaitingRegion = []
        if isSharing { held.forEach(enqueue) }
    }

    // MARK: Consent

    /// Welcome's Allow, or the Settings switch turned on.
    func allow() { setChoice(.allowed) }

    /// Welcome's No thanks, or the Settings switch turned off. Deletes the queue.
    func decline() { setChoice(.declined) }

    func setSharing(_ on: Bool) { on ? allow() : decline() }

    private func setChoice(_ newChoice: AppMilestoneChoice) {
        guard delivery != .disabled else { return }
        choice = newChoice
        state.choice = newChoice
        if newChoice == .declined {
            state.queue = []
            awaitingRegion = []
        }
        persist()
    }

    // MARK: Recording

    func record(_ name: AppMilestoneName, _ label: String = "") {
        let event = AppMilestoneEvent(name, label)
        guard delivery != .disabled else { return }
        guard event.isAllowed else {
            Self.logger.fault("Unknown milestone \(event.key, privacy: .public)")
            assertionFailure("Unknown milestone \(event.key)")
            return
        }
        if !regionResolved && choice == .undecided {
            // Decide once the region is known (opt-out queues it, opt-in drops it).
            if !awaitingRegion.contains(event) && !state.recorded.contains(event.key) {
                awaitingRegion.append(event)
            }
            return
        }
        guard isSharing else { return }
        enqueue(event)
    }

    private func enqueue(_ event: AppMilestoneEvent) {
        guard !state.recorded.contains(event.key), state.queue.count < Self.queueLimit else { return }
        state.recorded.insert(event.key)
        state.queue.append(event)
        persist()
    }

    // MARK: Delivery

    /// Sends the queue in batches of at most 20. 204 clears a batch, 400 drops
    /// it, any other result keeps the rest for the next trigger. No retry loop.
    func flush() async {
        guard delivery != .disabled, !isFlushing, consentBasis != nil else { return }
        isFlushing = true
        defer { isFlushing = false }
        while !state.queue.isEmpty, let consent = consentBasis {
            let batch = Array(state.queue.prefix(Self.batchLimit))
            guard let version else {
                // A suffixed version is never sent; log once and keep nothing.
                Self.logger.info("Milestones not sent: version is not MAJOR.MINOR[.PATCH]")
                if delivery == .logOnly { log(batch, consent: consent, version: "unsendable") }
                remove(batch)
                return
            }
            let payload = AppMilestonePayload(consent: consent, platform: platform, version: version, events: batch)
            if delivery == .logOnly {
                log(batch, consent: consent, version: version)
                remove(batch)
                continue
            }
            guard let body = try? JSONEncoder().encode(payload) else { return }
            #if os(iOS)
            let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "AppMilestones")
            #endif
            let status = await sender(body)
            #if os(iOS)
            if backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(backgroundTask) }
            #endif
            switch status {
            case 204, 400: remove(batch)
            default: return
            }
        }
    }

    private func remove(_ batch: [AppMilestoneEvent]) {
        state.queue.removeFirst(min(batch.count, state.queue.count))
        persist()
    }

    private func log(_ batch: [AppMilestoneEvent], consent: String, version: String) {
        let payload = AppMilestonePayload(consent: consent, platform: platform, version: version, events: batch)
        lastLoggedPayload = payload
        let json = (try? JSONEncoder().encode(payload)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        Self.logger.notice("App milestones (not sent, \(self.delivery == .logOnly ? "log-only" : "disabled", privacy: .public)): \(json, privacy: .public)")
    }

    private func persist() {
        guard delivery != .disabled else { return }
        store.save(state)
    }
}
