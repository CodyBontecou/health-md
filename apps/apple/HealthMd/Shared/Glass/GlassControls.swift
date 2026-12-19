import SwiftUI

struct GlassPrimaryButtonStyle: ButtonStyle {
    @Environment(\.glassPalette) private var palette
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .glassFont(.navTitle)
            .foregroundStyle(palette.accentInk)
            .frame(maxWidth: .infinity, minHeight: GlassMetrics.primaryButtonHeight)
            .background(Capsule().fill(palette.accent))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.4)
            .contentShape(Capsule())
    }
}

/// A neutral full-width button (AutomationDetailG's Run now / Duplicate / Pause):
/// 46pt capsule on `surface2` with an edge and a top highlight.
struct GlassSecondaryButtonStyle: ButtonStyle {
    @Environment(\.glassPalette) private var palette
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .glassFont(.body)
            .fontWeight(.medium)
            .foregroundStyle(palette.text)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background(Capsule().fill(palette.surface2))
            .overlay(Capsule().strokeBorder(palette.edge, lineWidth: 1))
            .overlay(alignment: .top) {
                Capsule().strokeBorder(palette.hi, lineWidth: 1)
                    .mask(LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .center))
            }
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
            .contentShape(Capsule())
    }
}

struct GlassToggleStyle: ToggleStyle {
    /// Draws only the switch. A custom style cannot read `.labelsHidden()`, so a switch
    /// whose label is shown beside it asks for this; the label still names it to VoiceOver.
    var labelsHidden = false

    @Environment(\.glassPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        Button {
            configuration.isOn.toggle()
        } label: {
            HStack {
                if !labelsHidden {
                    configuration.label
                    Spacer(minLength: 8)
                }
                ZStack(alignment: configuration.isOn ? .trailing : .leading) {
                    Capsule().fill(configuration.isOn ? palette.accent : palette.track)
                    Capsule()
                        .fill(Color.white)
                        .frame(
                            width: GlassMetrics.switchKnobSize.width,
                            height: GlassMetrics.switchKnobSize.height
                        )
                        .padding(2)
                }
                .frame(width: GlassMetrics.switchSize.width, height: GlassMetrics.switchSize.height)
                .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: configuration.isOn)
            }
            .frame(minHeight: GlassMetrics.touchTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }
        }
    }
}

struct GlassSegmentedControl<Value: Hashable>: View {
    struct Segment: Identifiable {
        let value: Value
        let title: String
        var id: Value { value }
    }

    let segments: [Segment]
    @Binding var selection: Value
    /// When set, segment `n` gets the identifier `<prefix>.<n>`, so UI tests need no labels.
    var accessibilityIdentifierPrefix: String?

    @Environment(\.glassPalette) private var palette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private enum Arrangement { case row, fittedRow, column }

    var body: some View {
        if dynamicTypeSize.isAccessibilitySize {
            // At accessibility sizes the segments stay side by side only while every label fits
            // whole; otherwise the choices stack one per line instead of truncating ("Stan…").
            ViewThatFits(in: .horizontal) {
                segmentsView(.fittedRow)
                segmentsView(.column)
            }
        } else {
            segmentsView(.row)
        }
    }

    private func segmentsView(_ arrangement: Arrangement) -> some View {
        let shape = arrangement == .column
            ? AnyShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            : AnyShape(Capsule())
        let layout = arrangement == .column
            ? AnyLayout(VStackLayout(spacing: 2))
            : AnyLayout(HStackLayout(spacing: 2))
        return layout {
            ForEach(Array(segments.enumerated()), id: \.element.id) { index, segment in
                segmentButton(index: index, segment: segment, arrangement: arrangement)
            }
        }
        .padding(3)
        .background(shape.fill(palette.surface))
        .overlay { border(arrangement == .column, cornerRadius: 20, color: palette.line) }
    }

    /// The control's own inset border: a capsule for a row, a rounded rectangle for a column.
    @ViewBuilder private func border(_ isColumn: Bool, cornerRadius: CGFloat, color: Color) -> some View {
        if isColumn {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous).strokeBorder(color, lineWidth: 1)
        } else {
            Capsule().strokeBorder(color, lineWidth: 1)
        }
    }

    private func segmentButton(index: Int, segment: Segment, arrangement: Arrangement) -> some View {
        // ExportNowG, CLIDestG, DiagnosticsG: the selected segment is a raised neutral
        // pill with bold text; the accent stays for chips and primary actions.
        let isSelected = segment.value == selection
        let shape = arrangement == .column
            ? AnyShape(RoundedRectangle(cornerRadius: 17, style: .continuous))
            : AnyShape(Capsule())
        return Button {
            selection = segment.value
        } label: {
            Group {
                switch arrangement {
                case .row:
                    Text(segment.title).lineLimit(1).minimumScaleFactor(0.8)
                case .fittedRow:
                    // Full width, unscaled: the row is only used when this fits.
                    Text(segment.title).lineLimit(1).fixedSize()
                case .column:
                    Text(segment.title).fixedSize(horizontal: false, vertical: true)
                }
            }
            .glassFont(.caption)
            .fontWeight(isSelected ? .bold : .medium)
            .foregroundStyle(palette.text)
            .padding(.horizontal, arrangement == .column ? 14 : 6)
            .padding(.vertical, arrangement == .column ? 6 : 0)
            .frame(
                maxWidth: .infinity,
                minHeight: GlassMetrics.segmentedHeight,
                alignment: arrangement == .column ? .leading : .center
            )
            .background {
                if isSelected {
                    shape
                        .fill(palette.glassStrong)
                        .overlay(alignment: .top) {
                            border(arrangement == .column, cornerRadius: 17, color: palette.hi)
                                .mask(LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .center))
                        }
                        .shadow(color: .black.opacity(0.18), radius: 1.5, y: 1)
                }
            }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(accessibilityIdentifierPrefix.map { "\($0).\(index)" } ?? "")
    }
}

struct GlassChip: View {
    let title: String
    var dotColor: Color?
    var isSelected = false
    let action: () -> Void

    @Environment(\.glassPalette) private var palette

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let dotColor {
                    Circle().fill(dotColor).frame(width: 8, height: 8).accessibilityHidden(true)
                }
                Text(title).lineLimit(1)
            }
            // The boards' chips: 34pt tall, 14pt semibold.
            .glassFont(.chip)
            .foregroundStyle(isSelected ? palette.accentInk : palette.text)
            .padding(.horizontal, 14)
            .frame(minHeight: GlassMetrics.chipHeight)
            .background(Capsule().fill(isSelected ? palette.accent : palette.surface2))
            .overlay(Capsule().strokeBorder(palette.edge, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .frame(minHeight: GlassMetrics.touchTarget)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

struct StatusBadge: View {
    let title: String
    let status: CoverageStatus

    @Environment(\.glassPalette) private var palette

    var body: some View {
        Text(title)
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .background(Capsule().fill(palette.surface2))
    }

    private var color: Color {
        switch status {
        case .complete: return palette.ok
        case .partial, .inProgress: return palette.accent
        case .missing: return palette.coral
        case .notDue, .paused: return palette.muted
        }
    }
}

/// Original logo from https://developers.google.com/workspace/drive/api/guides/branding.
struct GoogleDriveConnectionButton: View {
    let title: LocalizedStringKey
    /// True while Google's sign-in is open: the button shows progress in place of its logo.
    var isBusy = false
    let action: () -> Void

    /// Google's mobile Picker opens a folder on tap and selects it only on a long press,
    /// which testers missed on device (2026-11-21), so every connect surface explains it.
    static var pickerHint: String {
        String(
            localized: "In Google's picker, touch and hold a folder to select it, then tap Insert. Tapping a folder opens it.",
            comment: "Hint under the Google Drive connect button explaining how to choose a folder in Google's Picker"
        )
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                if isBusy {
                    ProgressView().frame(width: 24, height: 24)
                } else {
                    Image("GoogleDriveLogo")
                        .renderingMode(.original)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 24, height: 24)
                        .accessibilityHidden(true)
                }
                Text(isBusy ? "Waiting for Google…" : title)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, GlassMetrics.panelPadding)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: GlassMetrics.rowMinHeight)
        }
        .buttonStyle(GoogleDriveConnectionButtonStyle())
    }
}

private struct GoogleDriveConnectionButtonStyle: ButtonStyle {
    @Environment(\.glassPalette) private var palette
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .glassFont(.body)
            .fontWeight(.medium)
            .foregroundStyle(palette.text)
            .background(Capsule().fill(palette.surface2))
            .overlay(Capsule().strokeBorder(palette.line, lineWidth: 1))
            .contentShape(Capsule())
            .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
    }
}
