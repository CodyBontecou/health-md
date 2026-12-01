#if os(iOS)
import SwiftUI

/// Pure helpers of the composer's inline editor (#557), so they are unit tested.
enum ComposerInlineEdit {
    /// The time slider moves in quarter hours.
    static let minuteStep = 15
    /// Quarter-hour stops in a day: 0 (00:00) … 95 (23:45).
    static let timeStops = 0...(24 * 60 / minuteStep - 1)

    /// The slider stop of a saved time, rounded down to its quarter hour.
    static func timeStop(hour: Int, minute: Int) -> Int {
        let minutes = max(0, min(23, hour)) * 60 + max(0, min(59, minute))
        return minutes / minuteStep
    }

    static func time(atStop stop: Int) -> (hour: Int, minute: Int) {
        let minutes = max(timeStops.lowerBound, min(timeStops.upperBound, stop)) * minuteStep
        return (minutes / 60, minutes % 60)
    }

    /// The staged schedule with a new time. Only the time changes; the cadence stays.
    static func entry(_ entry: ScheduledExportEntry, settingTimeStop stop: Int) -> ScheduledExportEntry {
        var entry = entry
        let time = time(atStop: stop)
        entry.preferredHour = time.hour
        entry.preferredMinute = time.minute
        return entry
    }

    /// The staged schedule with a new look-back, clamped to what the schedule sheet allows.
    static func entry(_ entry: ScheduledExportEntry, settingLookback days: Int) -> ScheduledExportEntry {
        var entry = entry
        entry.lookbackDays = min(max(ExportSchedule.minimumLookbackDays, days), ExportSchedule.maximumLookbackDays)
        return entry
    }
}

/// The tray under the composer's file: tapping a choice in the sentence opens its control
/// here instead of pushing a page, so the sentence and the file above change as you drag.
/// Choices without a quick control (metrics, destination) link to their full page.
struct ComposerInlineEditor: View {
    let token: AutomationSentence.Token
    let settings: ExportSettingsSnapshot
    /// The schedule with staged edits; nil when the automation runs on demand.
    let entry: ScheduledExportEntry?
    let destination: String
    let onEntry: (ScheduledExportEntry) -> Void
    let onToggleFormat: (ExportFormat) -> Void
    let onSetNote: (Bool) -> Void
    /// Opens the full page or sheet for this choice.
    let onMore: () -> Void
    let onClose: () -> Void

    @Environment(\.glassPalette) private var palette

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(Self.title(for: token))
                    .glassFont(.caption)
                    .foregroundStyle(palette.muted)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button(String(localized: "Done")) { onClose() }
                    .glassFont(.chip)
                    .foregroundStyle(palette.accent)
                    .frame(minHeight: GlassMetrics.touchTarget)
                    .accessibilityIdentifier("glass.composer.inline.done")
            }
            control
        }
        .padding(.horizontal, 18)
        .padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("glass.composer.inline.\(token.rawValue)")
    }

    @ViewBuilder private var control: some View {
        switch token {
        case .when:
            if let entry { timeControl(entry) } else { onDemand }
        case .range:
            if let entry { rangeControl(entry) } else { onDemand }
        case .formats: formatsControl
        case .note: noteControl
        case .metrics:
            linkOnly(
                String(localized: "Check fields in the list below, or choose from every metric."),
                action: String(localized: "Choose metrics")
            )
        case .where:
            linkOnly(destination, action: String(localized: "Change destination"), monospaced: true)
        }
    }

    // MARK: - Controls

    private func timeControl(_ entry: ScheduledExportEntry) -> some View {
        let stop = ComposerInlineEdit.timeStop(hour: entry.preferredHour, minute: entry.preferredMinute)
        return VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: Self.timeLabel(hour: entry.preferredHour, minute: entry.preferredMinute))
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(palette.text)
                .contentTransition(.numericText())
            GlassStopSlider(
                value: Binding(
                    get: { stop },
                    set: { onEntry(ComposerInlineEdit.entry(entry, settingTimeStop: $0)) }
                ),
                range: ComposerInlineEdit.timeStops,
                majorTickEvery: 60 / ComposerInlineEdit.minuteStep * 6,
                accessibilityLabel: String(localized: "Preferred time"),
                accessibilityValue: { Self.timeLabel(hour: ComposerInlineEdit.time(atStop: $0).hour, minute: ComposerInlineEdit.time(atStop: $0).minute) }
            )
            .accessibilityIdentifier("glass.composer.inline.timeSlider")
            HStack {
                // Every six hours, midnight to midnight, under the major ticks.
                ForEach(0..<5, id: \.self) { index in
                    if index > 0 { Spacer(minLength: 0) }
                    Text(verbatim: Self.timeLabel(hour: (index * 6) % 24, minute: 0))
                        .font(.system(size: 11))
                        .foregroundStyle(palette.muted)
                }
            }
            .accessibilityHidden(true)
            moreButton(String(localized: "Cadence, days and refresh"))
        }
    }

    private func rangeControl(_ entry: ScheduledExportEntry) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(Self.lookbackLabel(entry.lookbackDays))
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(palette.text)
                .contentTransition(.numericText())
            GlassStopSlider(
                value: Binding(
                    get: { entry.lookbackDays },
                    set: { onEntry(ComposerInlineEdit.entry(entry, settingLookback: $0)) }
                ),
                range: ExportSchedule.minimumLookbackDays...ExportSchedule.maximumLookbackDays,
                majorTickEvery: 7,
                accessibilityLabel: String(localized: "Look back"),
                accessibilityValue: { Self.lookbackLabel($0) }
            )
            .accessibilityIdentifier("glass.composer.inline.lookbackSlider")
            Toggle(isOn: Binding(
                get: { entry.includeToday },
                set: { isOn in
                    var updated = entry
                    updated.includeToday = isOn
                    onEntry(updated)
                }
            )) {
                Text(String(localized: "Include today")).glassFont(.body).foregroundStyle(palette.text)
            }
            .toggleStyle(GlassToggleStyle())
            .accessibilityIdentifier("glass.composer.inline.includeToday")
        }
    }

    @ViewBuilder private var formatsControl: some View {
        if settings.dailyNotesOnlyModeEnabled {
            linkOnly(
                String(localized: "Daily Notes Only is on, so only the daily note is written."),
                action: String(localized: "Formats")
            )
        } else {
            VStack(alignment: .leading, spacing: 8) {
                SentenceFlowLayout(lineSpacing: 4) {
                    ForEach(ExportFormat.allCases, id: \.self) { format in
                        GlassChip(
                            title: format.localizedDisplayName,
                            isSelected: settings.exportFormats.contains(format)
                        ) { onToggleFormat(format) }
                        .padding(.trailing, 6)
                        .accessibilityIdentifier("glass.composer.inline.format.\(String(describing: format))")
                    }
                }
                moreButton(String(localized: "Markdown options"))
            }
        }
    }

    private var noteControl: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(get: { settings.dailyNoteInjection.enabled }, set: onSetNote)) {
                Text(String(localized: "Update my daily note")).glassFont(.body).foregroundStyle(palette.text)
            }
            .toggleStyle(GlassToggleStyle())
            .accessibilityIdentifier("glass.composer.inline.note")
            moreButton(String(localized: "Note folder and name"))
        }
    }

    private var onDemand: some View {
        linkOnly(String(localized: "This automation runs on demand."), action: String(localized: "Set a schedule"))
    }

    private func linkOnly(_ message: String, action: String, monospaced: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Group {
                if monospaced {
                    Text(verbatim: message).font(.system(size: 14, design: .monospaced))
                } else {
                    Text(verbatim: message).glassFont(.body)
                }
            }
            .foregroundStyle(palette.sec)
            .fixedSize(horizontal: false, vertical: true)
            moreButton(action)
        }
    }

    private func moreButton(_ title: String) -> some View {
        Button(action: onMore) {
            HStack(spacing: 4) {
                Text(title)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
            }
            .glassFont(.chip)
            .foregroundStyle(palette.accent)
            .frame(minHeight: GlassMetrics.touchTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("glass.composer.inline.more")
    }

    // MARK: - Copy

    static func title(for token: AutomationSentence.Token) -> String {
        switch token {
        case .when: return String(localized: "When")
        case .range: return String(localized: "Dates")
        case .metrics: return String(localized: "Metrics")
        case .where: return String(localized: "Where")
        case .formats: return String(localized: "Formats")
        case .note: return String(localized: "Daily note")
        }
    }

    static func timeLabel(hour: Int, minute: Int) -> String {
        var components = DateComponents()
        components.hour = hour
        components.minute = minute
        let date = Calendar.current.date(from: components) ?? Date()
        return date.formatted(date: .omitted, time: .shortened)
    }

    /// "Yesterday" for one day, else "Last 7 days", as the sentence reads it.
    static func lookbackLabel(_ days: Int) -> String {
        days <= 1 ? String(localized: "Yesterday") : String(localized: "Last \(days) days")
    }
}

/// A slider that snaps to whole stops, with tick marks and a haptic tick per stop.
struct GlassStopSlider: View {
    @Binding var value: Int
    let range: ClosedRange<Int>
    /// A taller tick every this many stops.
    var majorTickEvery: Int = 1
    let accessibilityLabel: String
    let accessibilityValue: (Int) -> String

    @Environment(\.glassPalette) private var palette
    @State private var isDragging = false

    private static let knob: CGFloat = 28
    private static let track: CGFloat = 8

    var body: some View {
        GeometryReader { proxy in
            let width = max(proxy.size.width - Self.knob, 1)
            let span = CGFloat(max(range.upperBound - range.lowerBound, 1))
            let fraction = CGFloat(value - range.lowerBound) / span
            ZStack(alignment: .leading) {
                Capsule().fill(palette.track).frame(height: Self.track)
                    .padding(.horizontal, Self.knob / 2)
                Capsule().fill(palette.accent)
                    .frame(width: fraction * width + Self.knob / 2, height: Self.track)
                    .padding(.leading, Self.knob / 2)
                ticks(width: width, span: span)
                Circle()
                    .fill(Color.white)
                    .shadow(color: .black.opacity(0.25), radius: isDragging ? 5 : 2, y: 1)
                    .frame(width: Self.knob, height: Self.knob)
                    .scaleEffect(isDragging ? 1.15 : 1)
                    .offset(x: fraction * width)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { drag in
                        isDragging = true
                        let x = min(max(drag.location.x - Self.knob / 2, 0), width)
                        let stop = range.lowerBound + Int((x / width * span).rounded())
                        if stop != value { value = stop }
                    }
                    .onEnded { _ in isDragging = false }
            )
            .animation(.snappy(duration: 0.15), value: isDragging)
        }
        .frame(height: 44)
        .sensoryFeedback(.selection, trigger: value)
        .accessibilityElement()
        .accessibilityLabel(accessibilityLabel)
        .accessibilityValue(accessibilityValue(value))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: value = min(range.upperBound, value + 1)
            case .decrement: value = max(range.lowerBound, value - 1)
            @unknown default: break
            }
        }
    }

    private func ticks(width: CGFloat, span: CGFloat) -> some View {
        let every = max(majorTickEvery, 1)
        let stops = Array(stride(from: range.lowerBound, through: range.upperBound, by: every))
        return ZStack(alignment: .leading) {
            ForEach(stops, id: \.self) { stop in
                Capsule()
                    .fill(stop <= value ? palette.accentInk.opacity(0.6) : palette.muted.opacity(0.5))
                    .frame(width: 2, height: 4)
                    .offset(x: Self.knob / 2 - 1 + CGFloat(stop - range.lowerBound) / span * width)
            }
        }
        .accessibilityHidden(true)
    }
}
#endif
