#if os(iOS)
import SwiftUI

/// Pieces shared by the clinic daily-connection screens (ConnectedApp canvas): a tinted state icon,
/// the eyebrow/title/subtitle header, and grouped key-value rows with an optional lock.
enum ClinicTone { case good, warn, plain, info }

struct ClinicStateIcon: View {
    let systemImage: String
    let tone: ClinicTone
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Image(systemName: systemImage)
            .glassScaledFont(30, weight: .semibold, relativeTo: .title)
            .foregroundStyle(color)
            .frame(width: 72, height: 72)
            .background(Circle().fill(color.opacity(0.16)))
            .padding(.top, 24)
            .accessibilityHidden(true)
    }

    private var color: Color {
        switch tone {
        case .good: return palette.ok
        case .warn: return palette.coral
        case .plain: return palette.muted
        case .info: return palette.accent
        }
    }
}

struct ClinicHeader: View {
    var eyebrow: String?
    let title: String
    var subtitle: String?
    /// Identifier of the title, unique per screen, so a test can tell the states apart.
    let id: String
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let eyebrow {
                Text(eyebrow).glassFont(.body).foregroundStyle(palette.muted)
                    .accessibilityIdentifier("\(id).eyebrow")
            }
            Text(title).glassFont(.screenTitle).foregroundStyle(palette.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(id)
            if let subtitle {
                Text(subtitle).glassFont(.body).foregroundStyle(palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("\(id).subtitle")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ClinicKeyValue: Identifiable {
    let key: String
    let value: String
    var locked = false
    var id: String { key }
}

/// A labelled glass panel of read-only rows ("What Example Clinic gets", "Status", …).
struct ClinicKeyValueGroup: View {
    var label: String?
    let rows: [ClinicKeyValue]
    var foot: String?
    var id: String?
    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let label, !label.isEmpty { GlassSectionLabel(title: label) }
            GlassPanel {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    GlassRow(title: row.key) {
                        HStack(spacing: 6) {
                            Text(row.value).glassFont(.body).foregroundStyle(palette.muted)
                                .multilineTextAlignment(.trailing).lineLimit(3)
                                .padding(.vertical, 8)
                            if row.locked {
                                Image(systemName: "lock.fill")
                                    .glassScaledFont(12, weight: .semibold, relativeTo: .footnote)
                                    .foregroundStyle(palette.muted)
                                    .accessibilityLabel(String(localized: "Locked"))
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier(id.map { "\($0).\(index)" } ?? "")
                    .overlay(alignment: .top) {
                        if index > 0 {
                            Rectangle().fill(palette.line).frame(height: 1)
                                .padding(.horizontal, GlassMetrics.panelPadding)
                        }
                    }
                }
            }
            if let foot { ClinicFootnote(text: foot) }
        }
    }
}

struct ClinicFootnote: View {
    let text: String
    @Environment(\.glassPalette) private var palette

    var body: some View {
        Text(text).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 4)
    }
}

/// Fixed, localized wording for clinic times and dates. Never clinic-supplied text.
enum ClinicCopy {
    static func time(hour: Int, minute: Int) -> String {
        var components = DateComponents(); components.hour = hour; components.minute = minute
        let date = Calendar.current.date(from: components) ?? Date()
        return date.formatted(date: .omitted, time: .shortened)
    }

    /// A stored `HH:MM` in the phone's own format.
    static func time(_ value: String) -> String {
        time(hour: Int(value.prefix(2)) ?? 0, minute: Int(value.suffix(2)) ?? 0)
    }

    /// "15 types: Sleep, Heart, Activity".
    static func types(_ ids: some Collection<String>) -> String {
        String(localized: "\(ids.count) types: \(ClinicDataCatalog.groupSummary(ids))")
    }

    static func cadence(_ value: String) -> String { String(localized: "Every day at \(time(value))") }

    /// "Today, 7:05 AM", "Yesterday, …", "Tomorrow, …", otherwise date and time.
    static func dayAndTime(_ date: Date, calendar: Calendar = .current) -> String {
        let clock = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDateInToday(date) { return String(localized: "Today, \(clock)") }
        if calendar.isDateInYesterday(date) { return String(localized: "Yesterday, \(clock)") }
        if calendar.isDateInTomorrow(date) { return String(localized: "Tomorrow, \(clock)") }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    static func nextSend(hour: Int, minute: Int, now: Date = Date(), calendar: Calendar = .current) -> Date {
        let today = calendar.date(bySettingHour: hour, minute: minute, second: 0, of: now) ?? now
        return today > now ? today : (calendar.date(byAdding: .day, value: 1, to: today) ?? today)
    }

    /// "Cost to you": the clinic pays for sending to it, never for the patient's own exports.
    static func paidBy(_ clinic: String) -> String { String(localized: "Free for sending to \(clinic)") }

    /// "Your connection with <clinic> ends on <date>": the 14-day notice after the clinic ended it.
    /// Wording only; the patient's own plan applies throughout (owner decision 2026-12-27).
    static func graceEnds(clinic: String, end: Date) -> String {
        String(localized: "Your connection with \(clinic) ends on \(end.formatted(date: .abbreviated, time: .omitted))")
    }
}
/// Read-only endpoint page for the clinic-managed export: Settings' API endpoint and the
/// automation endpoint editor show this instead of editable fields.
struct ClinicManagedEndpointView: View {
    let clinicName: String
    let endpoint: String
    var presentedAsSheet = false
    @Environment(\.glassPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if presentedAsSheet {
            NavigationStack { content }
        } else {
            content
        }
    }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                ClinicHeader(eyebrow: String(localized: "Managed by \(clinicName)"),
                             title: String(localized: "API endpoint"), id: "clinic.managedEndpoint")
                GlassBanner(title: String(localized: "This address comes from \(clinicName). Choose what is sent in Clinic access."),
                            systemImage: "lock", tone: .info)
                ClinicKeyValueGroup(label: String(localized: "Set by \(clinicName)"), rows: [
                    ClinicKeyValue(key: String(localized: "Sent to"),
                                   value: URL(string: endpoint)?.host ?? endpoint, locked: true),
                ], foot: String(localized: "Your own exports, like your Obsidian vault, stay separate and yours."),
                   id: "clinic.managedEndpoint.row")
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 8)
            .padding(.bottom, 40)
        }
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(String(localized: "API endpoint"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if presentedAsSheet {
                ToolbarItem(placement: .confirmationAction) {
                    Button(String(localized: "Done")) { dismiss() }
                }
            }
        }
    }
}
#endif
