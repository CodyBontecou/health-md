#if os(iOS)
import SwiftUI

/// Recent runs on the automation detail (Health.md canvas board 5): the
/// newest runs from `AutomationRunStore` (contract automation-runs-v1), each
/// with its fix. Hidden while the automation has no recorded runs.
struct AutomationRecentRunsSection: View {
    let profileID: UUID
    @ObservedObject var runs: AutomationRunStore
    let onSignIn: () -> Void
    let onRunNow: () -> Void

    /// Rows shown here; the store keeps up to 20.
    static let visibleRunCount = 5

    @Environment(\.glassPalette) private var palette
    @Environment(\.openURL) private var openURL

    private var records: [AutomationRunRecord] {
        Array(runs.runs(for: profileID.uuidString.lowercased()).prefix(Self.visibleRunCount))
    }

    var body: some View {
        if !records.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                GlassSectionLabel(title: String(localized: "Recent runs"))
                    .accessibilityIdentifier("glass.automation.recentRuns")
                GlassPanel {
                    ForEach(Array(records.enumerated()), id: \.element.id) { index, record in
                        if index > 0 { GlassRowDivider() }
                        row(record, index: index)
                    }
                }
            }
        }
    }

    private func row(_ record: AutomationRunRecord, index: Int) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: Self.systemImage(record.outcome))
                .glassScaledFont(15, weight: .semibold, relativeTo: .body)
                .foregroundStyle(Self.isProblem(record.outcome) ? palette.coral : palette.ok)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(Self.title(record))
                    .glassFont(.body)
                    .foregroundStyle(palette.text)
                Text(subtitle(record))
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.sec)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("glass.automation.run.\(index)")
            fixButton(record, index: index)
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .padding(.vertical, 10)
        .frame(minHeight: GlassMetrics.rowMinHeight)
    }

    @ViewBuilder private func fixButton(_ record: AutomationRunRecord, index: Int) -> some View {
        switch record.fix {
        case .signIn:
            fix(String(localized: "Sign in"), index: index, action: onSignIn)
        case .manageStorage:
            fix(String(localized: "Manage storage on Health.md Cloud"), index: index) {
                openURL(MyselfMdService.appsAndStorageURL)
            }
        case .askGuardian:
            fix(String(localized: "How a parent approves"), index: index) {
                openURL(MyselfMdService.familyURL)
            }
        case .openAppsAndStorage:
            fix(String(localized: "Open Apps and storage"), index: index) {
                openURL(MyselfMdService.appsAndStorageURL)
            }
        case .retry:
            fix(String(localized: "Run now"), index: index, action: onRunNow)
        case .none:
            EmptyView()
        }
    }

    private func fix(_ title: String, index: Int, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(.plain)
            .glassFont(.caption)
            .foregroundStyle(palette.text)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(Capsule().fill(palette.surface2))
            .frame(minHeight: GlassMetrics.touchTarget)
            .frame(maxWidth: 150)
            .accessibilityIdentifier("glass.automation.run.\(index).fix")
    }

    private func subtitle(_ record: AutomationRunRecord) -> String {
        let when = record.finishedAt.formatted(.relative(presentation: .named))
        switch record.outcome {
        case .signedOut:
            return String(localized: "\(when). These days send on the next run after you sign in.")
        case .storageFull:
            return String(localized: "\(when). These days send on the next run once there is room.")
        case .consentRequired:
            return String(localized: "\(when). These days send on the next run after a parent or guardian approves.")
        case .historyLimit:
            return String(localized: "\(when). Not sent: older than the history your Health.md Cloud plan keeps.")
        case .partial, .failed:
            return String(localized: "\(when). The days that didn’t send go first on the next run.")
        case .sent, .nothingToSend:
            return when
        }
    }

    static func title(_ record: AutomationRunRecord) -> String {
        switch AutomationRunTitle(record) {
        case .sent(let days):
            return days == 1
                ? String(localized: "Sent 1 day")
                : String(localized: "Sent \(days) days")
        case .partial(let sent, let total):
            return String(localized: "Sent \(sent) of \(total) days")
        case .storageFull:
            return String(localized: "Storage full")
        case .signedOut:
            return String(localized: "Signed out of Health.md Cloud")
        case .consentRequired:
            return String(localized: "Waiting for a parent or guardian")
        case .historyLimit:
            return String(localized: "Older than your history limit")
        case .failed:
            return String(localized: "Didn’t send")
        case .nothingToSend:
            return String(localized: "Nothing new to send")
        }
    }

    static func isProblem(_ outcome: AutomationRunOutcome) -> Bool {
        switch outcome {
        case .sent, .nothingToSend: return false
        case .partial, .failed, .storageFull, .signedOut, .consentRequired, .historyLimit: return true
        }
    }

    static func systemImage(_ outcome: AutomationRunOutcome) -> String {
        switch outcome {
        case .sent: return "checkmark.circle.fill"
        case .nothingToSend: return "checkmark.circle"
        case .partial, .failed: return "exclamationmark.circle.fill"
        case .storageFull: return "externaldrive.fill.badge.exclamationmark"
        case .signedOut: return "person.crop.circle.badge.exclamationmark"
        case .consentRequired: return "figure.and.child.holdinghands"
        case .historyLimit: return "calendar.badge.exclamationmark"
        }
    }
}
#endif
