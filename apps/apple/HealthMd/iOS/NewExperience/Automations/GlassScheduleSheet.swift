#if os(iOS)
import SwiftUI
import UIKit

/// ScheduleG. Same fields and save path as `ProfileScheduleEditorSheet`, plus the same
/// pending-recovery discard as `ProfileScheduleSection`. A pushed page that saves as it
/// changes (`onSave` runs for each saved edit); where a caller can only present a sheet,
/// wrap it in `GlassPageSheet`.
struct GlassScheduleSheet: View {
    let profile: ExportProfile
    let entryStore: ScheduledExportEntryStore
    let onSave: (ScheduledExportEntry) -> Void

    /// The scheduling guide's section on what iOS does and does not guarantee.
    static let backgroundTimingURL = URL(
        string: "https://healthmd.app/docs/scheduling/#what-ios-does-and-does-not-guarantee"
    )!

    private enum ExpandedPicker { case start, time }

    @Environment(\.glassPalette) private var palette
    @Environment(\.openURL) private var openURL
    @EnvironmentObject private var configurationProtection: ConfigurationProtectionManager
    @EnvironmentObject private var schedulingManager: SchedulingManager
    @State private var draft: ScheduledExportEntry
    @State private var expandedPicker: ExpandedPicker?
    @State private var pendingRecoveryRange: String?
    @State private var showDiscardConfirmation = false
    @State private var isDiscardingRecovery = false
    @State private var showRecoveryError = false

    #if DEBUG && targetEnvironment(simulator)
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.layoutDirection) private var layoutDirection
    @State private var scheduleControlsMounted = false
    #endif

    init(
        profile: ExportProfile,
        entry: ScheduledExportEntry?,
        entryStore: ScheduledExportEntryStore,
        onSave: @escaping (ScheduledExportEntry) -> Void
    ) {
        self.profile = profile
        self.entryStore = entryStore
        self.onSave = onSave
        // No entry means no schedule: start the draft off so the toggle tells the truth.
        // Autosave takes the first value as its baseline, so an "on" draft here was
        // shown as scheduled yet never saved; turning it on is now a real change.
        _draft = State(initialValue: entry ?? ScheduledExportEntry(
            profileID: profile.id,
            isEnabled: false,
            frequency: .daily
        ))
    }

    private var hasPendingRecovery: Bool {
        schedulingManager.pendingRecoveryProfileIDs.contains(profile.id)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: GlassMetrics.sectionGap) {
                scheduleRows

                if profile.target == .apiEndpoint { ReceiverCoverageSettingsButton(profile: profile, style: .glass) }
                if hasPendingRecovery { pendingRecoveryCard }

                VStack(alignment: .leading, spacing: 6) {
                    section(nil) {
                        Button {
                            openURL(Self.backgroundTimingURL)
                        } label: {
                            GlassRow(
                                title: String(localized: "Background timing"),
                                subtitle: String(localized: "iOS chooses the exact moment; runs can slip when locked or in Low Power Mode")
                            ) { chevron }
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(.isLink)
                        .accessibilityIdentifier("glass.schedule.backgroundTiming")
                    }
                    footnote(String(localized: "Scheduled exports need an active trial, subscription or Lifetime access."))
                }
            }
            .padding(.horizontal, GlassMetrics.screenMargin)
            .padding(.top, 8)
            .padding(.bottom, 40)
        }
        .accessibilityIdentifier("glass.schedule.content")
        .tint(palette.accent)
        .background(palette.bg.ignoresSafeArea())
        .navigationTitle(String(localized: "Schedule"))
        .navigationBarTitleDisplayMode(.inline)
        .glassAutosave(draft, revert: { draft = $0 }, save: onSave)
        .task(id: schedulingManager.pendingRecoveryProfileIDs) { refreshPendingRecoveryRange() }
        .confirmationDialog(
            "Discard Pending Recovery?",
            isPresented: $showDiscardConfirmation,
            titleVisibility: .visible
        ) {
            Button("Discard Pending Recovery", role: .destructive, action: discardRecovery)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Discard unresolved scheduled exports for \(profile.name)? Your profile, API credentials, export history, completed files and completed-run progress stay unchanged. No export starts now; an enabled schedule waits for its next ordinary occurrence.")
        }
        .alert("Unable to discard pending recovery", isPresented: $showRecoveryError) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Pending recovery could not be fully cleared. Please try again. Your profile and credentials were not removed.")
        }
    }

    /// "Run on a schedule" passes the lock first: while settings are locked the switch
    /// stays put and nothing else happens. Otherwise it carries the former master
    /// switch's side effects, judged with this draft in place.
    private func setEnabled(_ isEnabled: Bool) {
        guard isEnabled != draft.isEnabled else { return }
        configurationProtection.performConfigurationChange {
            draft.isEnabled = isEnabled
            let others = entryStore.entries.filter { $0.profileID != profile.id }
            AutomationScheduleSwitch.didSwitch(
                isEnabled: isEnabled,
                entries: others + [draft],
                schedulingManager: schedulingManager
            )
        }
    }

    // MARK: - When

    @ViewBuilder private var scheduleRows: some View {
        #if DEBUG && targetEnvironment(simulator)
        if !dynamicTypeSize.isAccessibilitySize, HMDAutomationSentenceSurface.available(), let scheduleControlsFrame {
            if !scheduleControlsMounted { nativeScheduleRows(showFootnote: false) }
            mountedSchedule(frame: scheduleControlsFrame)
            if scheduleControlsMounted { nativeWhenRows(mounted: true) }
            if profile.target == .apiEndpoint { refreshFootnote }
        } else {
            nativeScheduleRows()
        }
        #else
        nativeScheduleRows()
        #endif
    }

    @ViewBuilder private func nativeScheduleRows(showFootnote: Bool = true) -> some View {
        section(nil) {
            GlassToggleRow(
                title: String(localized: "Run on a schedule"),
                subtitle: String(localized: "Runs even when this screen is closed"),
                isOn: Binding(get: { draft.isEnabled }, set: setEnabled)
            )
            .accessibilityIdentifier("glass.schedule.enabled")
        }
        section(String(localized: "When")) { nativeWhenRows(mounted: false) }
        VStack(alignment: .leading, spacing: 6) {
            section(String(localized: "Today")) { todayRows }
            if showFootnote && profile.target == .apiEndpoint { refreshFootnote }
        }
    }

    private var refreshFootnote: some View {
        footnote(String(localized: "API profiles resend a full JSON snapshot each refresh — your endpoint should replace or upsert."))
    }

    #if DEBUG && targetEnvironment(simulator)
    private func mountedSchedule(frame: String) -> some View {
        MountedAutomationSurface(frame: frame, accepted: $scheduleControlsMounted, onChoice: chooseScheduleControl)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: scheduleControlsMounted ? nil : 0)
            .clipped()
            .accessibilityHidden(!scheduleControlsMounted)
    }
    #endif

    @ViewBuilder private func nativeWhenRows(mounted: Bool) -> some View {
        if !mounted {
            VStack(alignment: .leading, spacing: 8) {
                label(String(localized: "Repeat"))
                GlassSegmentedControl(
                    segments: ScheduleFrequency.allCases.map { .init(value: $0, title: $0.description) },
                    selection: frequency
                )
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .padding(.vertical, 12)
        }

        if !mounted && draft.frequency == .weekly {
            divider
            GlassRow(title: String(localized: "Day")) {
                menuPicker(String(localized: "Day"), selection: Binding(get: { draft.weekday }, set: pickWeekday),
                           values: Array(1...7)) {
                    ExportProfileCadenceSummary.weekdayName($0)
                }
            }
        }

        if draft.frequency == .custom {
            if !mounted {
                divider
                GlassRow(title: String(localized: "Every")) {
                    GlassCountStepper(
                        title: String(localized: "Every"),
                        value: $draft.customInterval,
                        range: 1...365,
                        valueText: ScheduleSheetCopy.count(draft.customInterval, unit: draft.customUnit),
                        unit: GlassCountStepper.UnitChoice(
                            title: String(localized: "Unit"),
                            selection: customUnit,
                            values: ScheduleIntervalUnit.allCases,
                            label: { ScheduleDisplayCopy.unitChoiceLabel($0) }
                        ),
                        setValue: { value, delta in
                            editSchedule(.interval(delta)) { $0.customInterval = value }
                        }
                    )
                }
                divider
                disclosureRow(String(localized: "Starting"), value: startDateLabel, picker: .start,
                              identifier: "glass.schedule.starting")
            }
            if expandedPicker == .start {
                DatePicker(String(localized: "Starting"), selection: startDate, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .labelsHidden()
                    .padding(.horizontal, GlassMetrics.panelPadding)
            }
        }

        if !mounted {
            divider
            disclosureRow(String(localized: "Preferred time"), value: timeLabel, picker: .time,
                          identifier: "glass.schedule.preferredTime")
        }
        if expandedPicker == .time {
            DatePicker(String(localized: "Preferred time"), selection: time, displayedComponents: .hourAndMinute)
                .datePickerStyle(.wheel)
                .labelsHidden()
                .frame(maxWidth: .infinity)
        }

        if !mounted {
            divider
            GlassRow(
                title: String(localized: "Look back"),
                subtitle: String(localized: "Re-exports recent days to catch late data")
            ) {
                GlassCountStepper(
                    title: String(localized: "Look back"),
                    value: $draft.lookbackDays,
                    range: ExportSchedule.minimumLookbackDays...ExportSchedule.maximumLookbackDays,
                    valueText: ScheduleSheetCopy.count(draft.lookbackDays, unit: .day),
                    setValue: { value, delta in
                        editSchedule(.lookback(delta)) { $0.lookbackDays = value }
                    }
                )
            }
        }

        if !mounted {
            divider
            GlassToggleRow(
                title: String(localized: "Include today"),
                subtitle: String(localized: "End each range on today instead of yesterday"),
                isOn: includeToday
            )
        }
    }

    #if DEBUG && targetEnvironment(simulator)
    private var scheduleControlsFrame: String? {
        func rgba(_ color: Color) -> String? {
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            guard UIColor(color).getRed(&red, green: &green, blue: &blue, alpha: &alpha) else { return nil }
            return "#" + [red, green, blue, alpha].map {
                String(format: "%02x", Int((min(max($0, 0), 1) * 255).rounded()))
            }.joined()
        }
        func stepper(_ count: Int, title: String, unit: ScheduleIntervalUnit) -> [Any] {
            [title, ScheduleSheetCopy.count(count, unit: unit),
             String(localized: "Decrease \(title)"), String(localized: "Increase \(title)")]
        }
        let interval = stepper(draft.customInterval, title: String(localized: "Every"), unit: draft.customUnit)
        let colors = [palette.text, palette.track, palette.glassStrong, palette.text].compactMap(rgba)
        guard colors.count == 4 else { return nil }
        let weekdays: [Any] = [
            String(localized: "Day"),
            (1...7).map { ["day\($0)", ExportProfileCadenceSummary.weekdayName($0)] },
        ]
        let unit: [Any] = [
            String(localized: "Unit"),
            ScheduleIntervalUnit.allCases.map { ["u-\($0.rawValue)", ScheduleDisplayCopy.unitChoiceLabel($0)] },
        ]
        let start: Any
        if draft.frequency == .custom {
            guard let anchor = ComposerDraftComparison.scheduleEpochDay(draft.customAnchorDate, timeZone: .current) else { return nil }
            start = [String(localized: "Starting"), startDateLabel, anchor] as [Any]
        } else {
            start = NSNull()
        }
        let time: [Any] = [String(localized: "Preferred time"), timeLabel, draft.preferredHour, draft.preferredMinute]
        let details: [Any] = [weekdays, unit, start, time]
        let refresh: [Any] = [
            String(localized: "Refresh Interval"),
            ExportSchedule.todayRefreshMinuteOptions.map { ["r\($0)", ExportSchedule.todayRefreshLabel($0)] },
        ]
        let policy: [Any] = [
            String(localized: "When"), String(localized: "Today"),
            [String(localized: "Run on a schedule"), String(localized: "Runs even when this screen is closed"), draft.isEnabled],
            [String(localized: "Refresh today"), String(localized: "Keeps today’s partial file fresh")],
            [String(localized: "Include today"), String(localized: "End each range on today instead of yesterday")],
            refresh, ComposerDraftComparison.todayPolicyFrame(draft),
        ]
        let cadence: [Any] = ["apple", draft.frequency.rawValue.lowercased(), draft.customInterval, draft.customUnit.rawValue,
                              ExportSchedule.clampedWeekdayValue(draft.weekday), draft.lookbackDays]
        let frame: [Any] = [
            "schedule", layoutDirection == .rightToLeft ? "rtl" : "ltr", cadence,
            String(localized: "Repeat"), ScheduleFrequency.allCases.map(\.description), interval,
            stepper(draft.lookbackDays, title: String(localized: "Look back"), unit: .day),
            String(localized: "Re-exports recent days to catch late data"), colors, details, policy,
        ]
        guard let bytes = try? JSONSerialization.data(withJSONObject: frame), bytes.count <= 16_384 else { return nil }
        return String(decoding: bytes, as: UTF8.self)
    }

    private func chooseScheduleControl(_ action: String) {
        switch action {
        case _ where action.hasPrefix("q"):
            guard let selection = projectedScheduleRepeat(action, current: draft.frequency) else { return }
            frequency.wrappedValue = selection
        case _ where action.hasPrefix("a"):
            guard draft.frequency == .custom,
                  let anchor = ComposerDraftComparison.scheduleEpochDay(draft.customAnchorDate, timeZone: .current),
                  action == "a\(anchor)" else { return }
            togglePicker(.start)
        case _ where action.hasPrefix("p"):
            if projectedScheduleTimePicker(action, hour: draft.preferredHour, minute: draft.preferredMinute) {
                togglePicker(.time)
            }
        case _ where action.hasPrefix("s"):
            if let enabled = projectedScheduleToggle(action, prefix: "s", current: draft.isEnabled) {
                setEnabled(enabled)
            }
        case _ where action.hasPrefix("f"):
            if let enabled = projectedScheduleToggle(action, prefix: "f", current: draft.todayRefreshEnabled) {
                refreshEnabled.wrappedValue = enabled
            }
        case _ where action.hasPrefix("t"):
            if let included = projectedScheduleToggle(action, prefix: "t", current: draft.includeToday) {
                includeToday.wrappedValue = included
            }
        case _ where action.hasPrefix("r"):
            if let minutes = projectedScheduleRefreshInterval(action, current: draft.todayRefreshMinutes,
                                                               enabled: draft.todayRefreshEnabled) {
                refreshInterval.wrappedValue = minutes
            }
        case _ where action.hasPrefix("w"):
            let current = ExportSchedule.clampedWeekdayValue(draft.weekday)
            guard draft.frequency == .weekly, let weekday = projectedScheduleWeekday(action, current: current) else { return }
            pickWeekday(weekday)
        case _ where action.hasPrefix("u"):
            if draft.frequency == .custom, let unit = projectedScheduleUnit(action, current: draft.customUnit) {
                customUnit.wrappedValue = unit
            }
        case _ where action.hasPrefix("i"):
            guard draft.frequency == .custom,
                  let target = projectedScheduleStep(action, current: draft.customInterval, range: 1...365) else { return }
            editSchedule(.interval(target - draft.customInterval)) { $0.customInterval = target }
        case _ where action.hasPrefix("b"):
            let bounds = ExportSchedule.minimumLookbackDays...ExportSchedule.maximumLookbackDays
            guard let target = projectedScheduleStep(action, current: draft.lookbackDays, range: bounds) else { return }
            editSchedule(.lookback(target - draft.lookbackDays)) { $0.lookbackDays = target }
        default: break
        }
    }

    private func projectedScheduleTimePicker(_ command: String, hour: Int, minute: Int) -> Bool {
        guard (0...23).contains(hour), (0...59).contains(minute) else { return false }
        let bytes = Array(command.utf8.prefix(6))
        let zero = UInt8(ascii: "0")
        return bytes == [UInt8(ascii: "p"), zero + UInt8(hour / 10), zero + UInt8(hour % 10),
                         zero + UInt8(minute / 10), zero + UInt8(minute % 10)]
    }

    private func projectedScheduleRepeat(_ command: String, current: ScheduleFrequency) -> ScheduleFrequency? {
        let bytes = Array(command.utf8.prefix(5))
        let selected = current.rawValue.lowercased().utf8.first
        guard bytes.count == 4, bytes[0] == UInt8(ascii: "q"),
              bytes[1] == selected, bytes[2] == selected else { return nil }
        switch bytes[3] {
        case UInt8(ascii: "d"): return .daily
        case UInt8(ascii: "w"): return .weekly
        case UInt8(ascii: "c") where current == .custom: return .custom
        case UInt8(ascii: "t") where current != .custom: return .custom
        default: return nil
        }
    }

    private func projectedScheduleStep(_ command: String, current: Int, range: ClosedRange<Int>) -> Int? {
        guard (3...5).contains(command.utf8.count), command.first == "i" || command.first == "b" else { return nil }
        let delta: Int
        switch command.dropFirst().first {
        case "+": delta = 1
        case "-": delta = -1
        default: return nil
        }
        let text = command.dropFirst(2)
        guard let target = Int(text), String(target) == text, range.contains(target) else { return nil }
        let (expected, overflow) = current.addingReportingOverflow(delta)
        return !overflow && target == expected ? target : nil
    }

    private func projectedScheduleWeekday(_ command: String, current: Int) -> Int? {
        let bytes = Array(command.utf8.prefix(4))
        let digits = UInt8(ascii: "1")...UInt8(ascii: "7")
        let zero = UInt8(ascii: "0")
        guard bytes.count == 3, bytes[0] == UInt8(ascii: "w"),
              digits.contains(bytes[1]), digits.contains(bytes[2]),
              Int(bytes[1] - zero) == current else { return nil }
        return Int(bytes[2] - zero)
    }

    private func projectedScheduleUnit(_ command: String, current: ScheduleIntervalUnit) -> ScheduleIntervalUnit? {
        let bytes = Array(command.utf8.prefix(5))
        guard bytes.count == 4, bytes[0] == UInt8(ascii: "u"), bytes[1] == UInt8(ascii: "-"),
              bytes[2] == current.rawValue.utf8.first else { return nil }
        switch bytes[3] {
        case UInt8(ascii: "d"): return .day
        case UInt8(ascii: "w"): return .week
        case UInt8(ascii: "m"): return .month
        default: return nil
        }
    }

    private func projectedScheduleToggle(_ command: String, prefix: Unicode.Scalar, current: Bool) -> Bool? {
        let bytes = Array(command.utf8.prefix(4))
        let zero = UInt8(ascii: "0")
        let one = UInt8(ascii: "1")
        guard bytes.count == 3, bytes[0] == UInt8(ascii: prefix), bytes[1] == (current ? one : zero) else { return nil }
        switch bytes[2] {
        case zero: return false
        case one: return true
        default: return nil
        }
    }

    private func projectedScheduleRefreshInterval(_ command: String, current: Int, enabled: Bool) -> Int? {
        let bytes = Array(command.utf8.prefix(8))
        let zero = UInt8(ascii: "0")
        let digits = zero...UInt8(ascii: "9")
        guard enabled, bytes.count == 7, bytes[0] == UInt8(ascii: "r"),
              bytes.dropFirst().allSatisfy(digits.contains) else { return nil }
        let before = bytes[1...3].reduce(0) { $0 * 10 + Int($1 - zero) }
        let target = bytes[4...6].reduce(0) { $0 * 10 + Int($1 - zero) }
        let options = ExportSchedule.todayRefreshMinuteOptions
        guard before == current, options.contains(before), options.contains(target) else { return nil }
        return target
    }
    #endif

    // MARK: - Today

    @ViewBuilder private var todayRows: some View {
        GlassToggleRow(
            title: String(localized: "Refresh today"),
            subtitle: String(localized: "Keeps today’s partial file fresh"),
            isOn: refreshEnabled
        )
        .accessibilityIdentifier("glass.schedule.todayRefresh")

        if draft.todayRefreshEnabled {
            divider
            VStack(alignment: .leading, spacing: 8) {
                label(String(localized: "Every"))
                GlassSegmentedControl(
                    segments: ExportSchedule.todayRefreshMinuteOptions.map {
                        .init(value: $0, title: ScheduleSheetCopy.refreshChipTitle(minutes: $0))
                    },
                    selection: refreshInterval
                )
                // The chips abbreviate; VoiceOver and UI tests read the full interval.
                .accessibilityRepresentation {
                    Picker(String(localized: "Refresh Interval"), selection: refreshInterval) {
                        ForEach(ExportSchedule.todayRefreshMinuteOptions, id: \.self) { minutes in
                            Text(ExportSchedule.todayRefreshLabel(minutes)).tag(minutes)
                        }
                    }
                    .pickerStyle(.segmented)
                }
                .accessibilityIdentifier("glass.schedule.refreshInterval")
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .padding(.vertical, 12)
        }
    }

    // MARK: - Pending recovery

    private var pendingRecoveryCard: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.arrow.circlepath")
                .foregroundStyle(palette.coral)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(String(localized: "Pending recovery"))
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(palette.text)
                Text(ScheduleSheetCopy.pendingRecoveryMessage(range: pendingRecoveryRange))
                    .font(.system(size: 14))
                    .foregroundStyle(palette.sec)
                    .fixedSize(horizontal: false, vertical: true)
                Button(role: .destructive) {
                    configurationProtection.performConfigurationChange {
                        showDiscardConfirmation = true
                    }
                } label: {
                    Text(String(localized: "Discard pending recovery"))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(palette.text)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 32)
                        .background(Capsule().fill(palette.surface2))
                        .overlay(Capsule().strokeBorder(palette.edge, lineWidth: 1))
                        .frame(minHeight: GlassMetrics.touchTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isDiscardingRecovery)
                .accessibilityIdentifier("glass.schedule.discardRecovery")
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
        .overlay(
            RoundedRectangle(cornerRadius: GlassMetrics.panelSmallRadius, style: .continuous)
                .strokeBorder(palette.coral, lineWidth: 1)
        )
    }

    private func refreshPendingRecoveryRange() {
        pendingRecoveryRange = hasPendingRecovery
            ? ScheduleSheetCopy.pendingRecoveryRange(schedulingManager.pendingRecoveryDates(profileID: profile.id))
            : nil
    }

    /// Protection may have been enabled while the confirmation was open.
    private func discardRecovery() {
        configurationProtection.performConfigurationChange {
            isDiscardingRecovery = true
            defer { isDiscardingRecovery = false }
            do {
                try schedulingManager.discardPendingRecovery(profileID: profile.id)
                _ = entryStore.allEntries()
            } catch {
                showRecoveryError = true
            }
        }
    }

    // MARK: - Building blocks

    private func section<Content: View>(
        _ title: String?,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title {
                GlassSectionLabel(title: title)
                    .padding(.horizontal, 20)
                    .accessibilityAddTraits(.isHeader)
            }
            GlassPanel {
                VStack(alignment: .leading, spacing: 0) { content() }
                    .padding(.vertical, 4)
            }
        }
    }

    private var divider: some View {
        palette.line
            .frame(height: 1)
            .padding(.horizontal, GlassMetrics.panelPadding)
            .accessibilityHidden(true)
    }

    private var chevron: some View {
        Image(systemName: "chevron.right")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(palette.muted)
            .accessibilityHidden(true)
    }

    private func footnote(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 13))
            .foregroundStyle(palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 20)
    }

    private func label(_ text: String) -> some View {
        Text(text).glassFont(.body).foregroundStyle(palette.text)
    }

    private func disclosureRow(
        _ title: String,
        value: String,
        picker: ExpandedPicker,
        identifier: String
    ) -> some View {
        let isExpanded = expandedPicker == picker
        return Button {
            togglePicker(picker)
        } label: {
            GlassRow(title: title) {
                Text(value)
                    .font(.system(size: 15))
                    .foregroundStyle(isExpanded ? palette.accent : palette.muted)
                chevron.rotationEffect(.degrees(isExpanded ? 90 : 0))
            }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(identifier)
    }

    private func menuPicker<Value: Hashable>(
        _ title: String,
        selection: Binding<Value>,
        values: [Value],
        name: @escaping (Value) -> String
    ) -> some View {
        Picker(title, selection: selection) {
            ForEach(values, id: \.self) { Text(name($0)).tag($0) }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .tint(palette.muted)
        .accessibilityLabel(title)
    }

    private func togglePicker(_ picker: ExpandedPicker) {
        withAnimation(.snappy(duration: 0.2)) {
            expandedPicker = expandedPicker == picker ? nil : picker
        }
    }

    private var startDateLabel: String {
        draft.customAnchorDate.formatted(date: .abbreviated, time: .omitted)
    }

    // MARK: - Bindings

    private var refreshEnabled: Binding<Bool> {
        todayBinding(\.todayRefreshEnabled, edit: ComposerDraftComparison.TodayEdit.refreshEnabled)
    }

    private var refreshInterval: Binding<Int> {
        todayBinding(\.todayRefreshMinutes, edit: ComposerDraftComparison.TodayEdit.refreshInterval)
    }

    private var includeToday: Binding<Bool> {
        todayBinding(\.includeToday, edit: ComposerDraftComparison.TodayEdit.includeToday)
    }

    private func todayBinding<Value>(
        _ key: WritableKeyPath<ScheduledExportEntry, Value>,
        edit: @escaping (Value) -> ComposerDraftComparison.TodayEdit
    ) -> Binding<Value> {
        Binding(get: { draft[keyPath: key] }, set: { value in
            #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
            let before = draft
            #endif
            draft[keyPath: key] = value
            #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
            SyntheticComposerDraftObserver.observeTodayEdit(before: before, after: draft, edit: edit(value))
            #endif
        })
    }

    private func editSchedule(
        _ edit: ComposerDraftComparison.ScheduleEdit,
        calendar: Calendar = .current,
        apply: (inout ScheduledExportEntry) -> Void
    ) {
        #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        let before = draft
        #endif
        apply(&draft)
        #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observeScheduleEdit(before: before, after: draft, edit: edit, timeZone: calendar.timeZone)
        #endif
    }

    /// Entering Custom starts its cadence today, matching the schedule settings editor.
    private var frequency: Binding<ScheduleFrequency> {
        Binding(
            get: { draft.frequency },
            set: { applyRepeat($0, restart: $0 == .custom && draft.frequency != .custom) }
        )
    }

    private func applyRepeat(_ selection: ScheduleFrequency, restart: Bool) {
        let calendar = Calendar.current
        let today = Date()
        editSchedule(.repeatChoice(selection, today), calendar: calendar) { draft in
            if restart { draft.customAnchorDate = calendar.startOfDay(for: today) }
            draft.frequency = selection
        }
    }

    private var customUnit: Binding<ScheduleIntervalUnit> {
        Binding(get: { draft.customUnit }, set: { unit in
            editSchedule(.unit(unit)) { $0.customUnit = unit }
        })
    }

    private func pickWeekday(_ weekday: Int) {
        guard draft.frequency == .weekly, (1...7).contains(weekday) else { return }
        #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        let before = draft
        #endif
        draft.weekday = weekday
        #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
        SyntheticComposerDraftObserver.observeWeekdayEdit(before: before, after: draft, weekday: weekday)
        #endif
    }

    private var startDate: Binding<Date> {
        Binding(
            get: { draft.customAnchorDate },
            set: { date in
                let calendar = Calendar.current
                editSchedule(.start(date), calendar: calendar) { $0.customAnchorDate = calendar.startOfDay(for: date) }
            }
        )
    }

    private var timeLabel: String {
        ExportProfileCadenceSummary.timeLabel(
            hour: draft.preferredHour,
            minute: draft.preferredMinute,
            locale: .current
        )
    }

    private var time: Binding<Date> {
        Binding(
            get: {
                Calendar.current.date(
                    bySettingHour: draft.preferredHour,
                    minute: draft.preferredMinute,
                    second: 0,
                    of: Date()
                ) ?? Date()
            },
            set: { newValue in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: newValue)
                let hour = parts.hour ?? 8
                let minute = parts.minute ?? 0
                #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
                let before = draft
                #endif
                draft.preferredHour = hour
                draft.preferredMinute = minute
                #if HEALTHMD_SYNTHETIC_COMPOSER_DRAFT_OBSERVER && targetEnvironment(simulator)
                SyntheticComposerDraftObserver.observeClockEdit(before: before, after: draft, hour: hour, minute: minute)
                #endif
            }
        )
    }
}

/// ScheduleG's "− 3 days +" capsule. One adjustable element for VoiceOver. With a unit
/// choice, the value in the middle is also a menu of units, so the unit stays inline.
private struct GlassCountStepper: View {
    struct UnitChoice {
        let title: String
        @Binding var selection: ScheduleIntervalUnit
        let values: [ScheduleIntervalUnit]
        let label: (ScheduleIntervalUnit) -> String
    }

    let title: String
    @Binding var value: Int
    let range: ClosedRange<Int>
    let valueText: String
    var unit: UnitChoice?
    let setValue: (Int, Int) -> Void

    @Environment(\.glassPalette) private var palette

    var body: some View {
        HStack(spacing: 0) {
            stepButton("−", delta: -1)
            if let unit {
                Menu {
                    Picker(unit.title, selection: unit.$selection) {
                        ForEach(unit.values, id: \.self) { Text(unit.label($0)).tag($0) }
                    }
                } label: {
                    valueLabel
                }
            } else {
                valueLabel
            }
            stepButton("+", delta: 1)
        }
        .background(Capsule().fill(palette.surface2))
        .overlay(Capsule().strokeBorder(palette.edge, lineWidth: 1))
        .frame(minHeight: GlassMetrics.touchTarget)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(valueText)
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: step(1)
            case .decrement: step(-1)
            @unknown default: break
            }
        }
        .accessibilityActions {
            if let unit {
                ForEach(unit.values.filter { $0 != unit.selection }, id: \.self) { choice in
                    Button(unit.label(choice)) { unit.selection = choice }
                }
            }
        }
    }

    private var valueLabel: some View {
        Text(valueText)
            .font(.system(size: 14, weight: .semibold))
            .monospacedDigit()
            .lineLimit(1)
            .foregroundStyle(palette.text)
            .frame(minWidth: 56)
            .contentShape(Rectangle())
    }

    private func stepButton(_ glyph: String, delta: Int) -> some View {
        Button { step(delta) } label: {
            Text(verbatim: glyph)
                .font(.system(size: 18))
                .frame(width: 38, height: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(palette.text)
        .disabled(!range.contains(value + delta))
    }

    private func step(_ delta: Int) {
        setValue(min(max(value + delta, range.lowerBound), range.upperBound), delta)
    }
}
#endif
