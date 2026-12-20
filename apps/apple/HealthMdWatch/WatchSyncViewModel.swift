import Combine
import Foundation
import HealthMdWatchSync

@MainActor
final class WatchSyncViewModel: ObservableObject {
    enum Banner: Equatable {
        case success(String)
        case info(String)
        case failure(String)
    }

    @Published private(set) var destinationName: String?
    @Published private(set) var credentialsLocked = false
    @Published private(set) var pending: WatchSyncPendingRequest?
    @Published private(set) var phase: WatchSyncPhase?
    @Published private(set) var isBusy = false
    @Published private(set) var banner: Banner?
    @Published private(set) var savedEndpoint = ""
    @Published private(set) var savedToken = ""

    private let credentials: any WatchSyncCredentialStoring
    private let service: WatchSyncService?
    private var observer: NSObjectProtocol?

    init(credentials: any WatchSyncCredentialStoring = KeychainWatchSyncCredentialStore()) {
        self.credentials = credentials
        if let journal = try? FileWatchSyncJournal.applicationSupport() {
            service = WatchSyncService(
                credentials: credentials,
                journal: journal,
                transport: URLSessionWatchSyncTransport(),
                capture: { starts, calendar in
                    await WatchSyncCaptureProvider.capture(dayStarts: starts, calendar: calendar)
                }
            )
        } else {
            service = nil
        }
        observer = NotificationCenter.default.addObserver(
            forName: .watchSyncDestinationChanged, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in self?.reload() }
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    var isConfigured: Bool { destinationName != nil }

    var phaseText: String? {
        switch phase {
        case .capturing: return String(localized: "Reading Health data…")
        case .uploading: return String(localized: "Uploading…")
        case nil: return nil
        }
    }

    func reload() {
        do {
            let settings = try credentials.load()
            credentialsLocked = false
            savedEndpoint = settings?.endpoint ?? ""
            savedToken = settings?.token ?? ""
            destinationName = settings.flatMap(WatchSyncDestination.init(settings:))?.displayName
        } catch WatchSyncCredentialError.locked {
            credentialsLocked = true
            destinationName = nil
        } catch {
            destinationName = nil
        }
        let loaded = try? service?.pendingRequest()
        pending = loaded?.delivered == true ? nil : loaded
    }

    func syncNow() async {
        guard let service, !isBusy else { return }
        isBusy = true
        banner = nil
        let result = await service.syncNow(progress: { [weak self] phase in
            await MainActor.run { self?.phase = phase }
        })
        finish(result)
    }

    func retry() async {
        guard let service, !isBusy else { return }
        isBusy = true
        banner = nil
        let result = await service.retryPending(progress: { [weak self] phase in
            await MainActor.run { self?.phase = phase }
        })
        finish(result)
    }

    func discardPending() {
        do {
            try service?.discardPending()
            banner = .info(String(localized: "Discarded the upload that wasn't delivered."))
        } catch {
            banner = .failure(String(localized: "Couldn't discard it. Unlock your Apple Watch and try again."))
        }
        reload()
    }

    /// Returns an error message, or `nil` when saved.
    func saveSetup(endpoint: String, token: String) -> String? {
        let settings = WatchSyncDestinationSettings(
            endpoint: endpoint.trimmingCharacters(in: .whitespacesAndNewlines), token: token
        )
        switch WatchSyncDestination.endpointProblem(for: settings.endpoint) {
        case .invalid:
            return String(localized: "Enter a valid http:// or https:// URL.")
        case .cleartextToInternetHost:
            return String(localized: "Use https:// for internet hosts. Plain http:// works only on your local network.")
        case nil:
            break
        }
        do {
            try credentials.save(settings)
        } catch WatchSyncCredentialError.locked {
            return String(localized: "Unlock your Apple Watch, then save again.")
        } catch {
            return String(localized: "Couldn't save the endpoint.")
        }
        reload()
        return nil
    }

    func removeSetup() {
        try? credentials.remove()
        reload()
    }

    private func finish(_ result: WatchSyncRunResult) {
        phase = nil
        isBusy = false
        banner = Self.banner(for: result)
        reload()
    }

    static func banner(for result: WatchSyncRunResult) -> Banner {
        switch result {
        case .uploaded(let records, let failed, let status):
            let days = records == 1
                ? String(localized: "Sent 1 day")
                : String(localized: "Sent \(records) days")
            let missing = failed > 0 ? String(localized: " · \(failed) without data") : ""
            return .success("\(days) (HTTP \(status))\(missing)")
        case .nothingToSend(let failures):
            let reasons = failures.compactMap { capture -> WatchSyncFailureReason? in
                if case .failed(_, _, let reason, _) = capture { return reason }
                return nil
            }
            if reasons.contains(.deviceLocked) {
                return .failure(String(localized: "Unlock your Apple Watch, then try again. Nothing was sent."))
            }
            if reasons.contains(.healthKitError) {
                return .failure(String(localized: "Couldn't read Health data on this Apple Watch. Nothing was sent."))
            }
            return .info(String(localized: "Nothing to send: this Apple Watch has no data for yesterday or today. If you expected data, check Health access."))
        case .notConfigured:
            return .failure(String(localized: "Set up an API endpoint first."))
        case .locked:
            return .failure(String(localized: "Unlock your Apple Watch, then try again."))
        case .pendingBlocksNewSync:
            return .failure(String(localized: "An earlier upload wasn't delivered. Retry or discard it first."))
        case .destinationChanged:
            return .failure(String(localized: "The endpoint or token changed since this upload was prepared, so it wasn't sent. Discard it to continue."))
        case .noPendingRequest:
            return .info(String(localized: "Nothing to retry."))
        case .storageUnavailable:
            return .failure(String(localized: "Couldn't prepare the upload, so nothing was sent."))
        case .cancelledBeforeUpload:
            return .info(String(localized: "Cancelled. Nothing was sent."))
        case .failed(let outcome, _):
            switch outcome {
            case .rejected(let status):
                return .failure(String(localized: "The endpoint answered HTTP \(status). Kept for retry."))
            case .offline:
                return .failure(String(localized: "No network connection. Kept for retry."))
            case .cancelled:
                return .failure(String(localized: "Upload cancelled. Kept for retry."))
            case .transportFailed:
                return .failure(String(localized: "Upload failed. Kept for retry."))
            case .accepted:
                return .success(String(localized: "Sent."))
            }
        }
    }
}
