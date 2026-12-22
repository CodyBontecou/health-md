#if os(iOS)
import SwiftUI

/// Output with myself.md (Health.md canvas board 3): account, the fixed
/// "myself.md records" format, "Also send history", and what a repeat send does.
/// Shown in place of the folder, filename and "When a file exists" settings.
struct GlassMyselfMdOutputSection: View {
    let profileID: UUID
    @ObservedObject var connections: MyselfMdConnectionStore
    let onSignIn: () -> Void
    let onStopSending: () -> Void

    @Environment(\.glassPalette) private var palette

    private var record: MyselfMdConnectionRecord? { connections.record(profileID: profileID) }
    private var isSignedOut: Bool { record == nil || record?.signedOutAt != nil }

    var body: some View {
        Group {
            GlassPanel {
                GlassLabeledValueRow(title: String(localized: "Account")) { _ in
                    accountValue
                }
                GlassRowDivider()
                GlassRow(title: String(localized: "Format"), subtitle: String(localized: "Fixed for myself.md")) {
                    Text("Records")
                        .glassFont(.body)
                        .foregroundStyle(palette.sec)
                        .accessibilityIdentifier("glass.output.myselfmd.format")
                }
            }

            GlassSectionLabel(title: String(localized: "Also send history"))
            GlassPanel {
                VStack(alignment: .leading, spacing: 8) {
                    if let queued = record?.historyQueuedAt {
                        Text("History was added to the first run on \(queued.formatted(date: .abbreviated, time: .omitted)). Later runs send new days.")
                            .glassFont(.rowSubtitle)
                            .foregroundStyle(palette.sec)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        GlassSegmentedControl(
                            segments: MyselfMdHistoryRange.allCases.map { .init(value: $0, title: Self.title($0)) },
                            selection: historyRange,
                            accessibilityIdentifierPrefix: "glass.output.myselfmd.history"
                        )
                        Text(Self.historyFootnote(historyRange.wrappedValue))
                            .glassFont(.rowSubtitle)
                            .foregroundStyle(palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("glass.output.myselfmd.historyNote")
                    }
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .padding(.vertical, 12)
            }

            GlassPanel {
                VStack(alignment: .leading, spacing: 6) {
                    Text("When a day was sent before").glassFont(.body).foregroundStyle(palette.text)
                    Text("myself.md keeps the newest version of each day. Sending the same day again is safe.")
                        .glassFont(.rowSubtitle)
                        .foregroundStyle(palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, GlassMetrics.panelPadding)
                .padding(.vertical, 12)
            }

            Text("Folder, subfolder, filename and format folders don’t apply: myself.md stores records, not files.")
                .glassFont(.rowSubtitle)
                .foregroundStyle(palette.muted)
                .padding(.horizontal, 4)

            if record != nil {
            GlassPanel {
                Button(role: .destructive, action: onStopSending) {
                    GlassRow(title: String(localized: "Stop sending to myself.md")) {
                        Image(systemName: "xmark.circle")
                            .foregroundStyle(palette.coral)
                            .accessibilityHidden(true)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("glass.output.myselfmd.stop")
            }
            }
        }
    }

    @ViewBuilder private var accountValue: some View {
        if isSignedOut {
            Button(action: onSignIn) {
                HStack(spacing: 6) {
                    Text("Signed out").foregroundStyle(palette.coral)
                    Text("Sign in").foregroundStyle(palette.accent).bold()
                }
                .glassFont(.body)
                .frame(minHeight: GlassMetrics.touchTarget)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("glass.output.myselfmd.signIn")
        } else {
            VStack(alignment: .trailing, spacing: 2) {
                Text(verbatim: record?.accountLabel ?? "")
                    .glassFont(.body)
                    .foregroundStyle(palette.text)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text("Connected")
                    .glassFont(.rowSubtitle)
                    .foregroundStyle(palette.ok)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("glass.output.myselfmd.account")
        }
    }

    private var historyRange: Binding<MyselfMdHistoryRange> {
        Binding(
            get: { record?.historyRange ?? .none },
            set: { connections.setHistoryRange($0, profileID: profileID) }
        )
    }

    static func title(_ range: MyselfMdHistoryRange) -> String {
        switch range {
        case .none: return String(localized: "None", comment: "myself.md history: send no history")
        case .month: return String(localized: "30 days")
        case .year: return String(localized: "1 year")
        case .everything: return String(localized: "Everything")
        }
    }

    static func historyFootnote(_ range: MyselfMdHistoryRange, today: Date = Date(), calendar: Calendar = .current) -> String {
        guard let days = range.lookbackDays else {
            return String(localized: "The first run also sends every day back to your first Health record. Later runs send new days.")
        }
        guard days > 0,
              let end = calendar.date(byAdding: .day, value: -1, to: calendar.startOfDay(for: today)),
              let start = calendar.date(byAdding: .day, value: -(days - 1), to: end) else {
            return String(localized: "Only new days are sent.")
        }
        let range = (start..<end.addingTimeInterval(1)).formatted(.interval.month(.abbreviated).day().year())
        return String(localized: "The first run also sends \(range). Later runs send new days.")
    }
}
#endif
