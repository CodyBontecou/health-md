import SwiftUI

struct GlassPanel<Content: View>: View {
    var cornerRadius: CGFloat = GlassMetrics.panelRadius
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassSurface(cornerRadius: cornerRadius)
    }
}

struct GlassRow<Leading: View, Trailing: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing

    @Environment(\.glassPalette) private var palette
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Group {
            if dynamicTypeSize.isAccessibilitySize {
                // At accessibility sizes the icon, the title and the trailing value (a short value,
                // a chevron, a checkmark) stay on one line while every word of the title fits
                // between them; the title and subtitle wrap at word breaks. Only a title that would
                // break mid-word moves the icon and the trailing value to a top line of their own,
                // giving the title the full width.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        leading
                        VStack(alignment: .leading, spacing: 2) {
                            ZStack(alignment: .topLeading) {
                                longestWordFloor
                                Text(title).glassFont(.body).foregroundStyle(palette.text)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(minWidth: 0, idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                            }
                            if let subtitle {
                                // An ideal width of 0 keeps a long subtitle from deciding the
                                // layout: it wraps to whatever width the title leaves.
                                Text(subtitle).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(minWidth: 0, idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        Spacer(minLength: 8)
                        trailing
                    }
                    .padding(.vertical, 8)
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 12) {
                            leading
                            Spacer(minLength: 8)
                            trailing
                        }
                        labels
                    }
                    .padding(.vertical, 10)
                }
            } else {
                HStack(spacing: 12) {
                    leading
                    // Rows of one title and one subtitle line keep their height; text that wraps
                    // to more lines grows the row instead of touching the card's edges.
                    labels.padding(.vertical, 8)
                    Spacer(minLength: 8)
                    trailing
                }
            }
        }
        .padding(.horizontal, GlassMetrics.panelPadding)
        .frame(
            minHeight: subtitle == nil ? GlassMetrics.rowMinHeight : GlassMetrics.rowWithSubtitleMinHeight
        )
        .contentShape(Rectangle())
    }

    /// Invisible and as wide as the title's longest word: the inline layout's ideal width, so it
    /// is chosen only when no word has to break.
    private var longestWordFloor: some View {
        ZStack(alignment: .leading) {
            ForEach(Array(title.split(separator: " ").enumerated()), id: \.offset) { _, word in
                Text(word).glassFont(.body).fixedSize()
            }
        }
        .hidden()
        .accessibilityHidden(true)
    }

    private var labels: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).glassFont(.body).foregroundStyle(palette.text)
            if let subtitle {
                Text(subtitle).glassFont(.rowSubtitle).foregroundStyle(palette.muted)
            }
        }
    }
}

extension GlassRow where Leading == EmptyView {
    init(title: String, subtitle: String? = nil, @ViewBuilder trailing: () -> Trailing) {
        self.init(title: title, subtitle: subtitle, leading: { EmptyView() }, trailing: trailing)
    }
}

struct GlassBanner: View {
    enum Tone { case info, warning, success }

    let title: String
    var message: String?
    var systemImage = "info.circle"
    var tone: Tone = .info

    @Environment(\.glassPalette) private var palette

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: systemImage)
                .foregroundStyle(toneColor)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).glassFont(.caption).foregroundStyle(palette.text)
                if let message {
                    Text(message).glassFont(.rowSubtitle).foregroundStyle(palette.sec)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(GlassMetrics.panelPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassSurface(cornerRadius: GlassMetrics.panelSmallRadius)
        .accessibilityElement(children: .combine)
    }

    private var toneColor: Color {
        switch tone {
        case .info: return palette.accent
        case .warning: return palette.coral
        case .success: return palette.ok
        }
    }
}

/// Glass chrome for a system `Form` whose order and wording are part of a consent flow.
private struct GlassFormChromeModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let palette = GlassPalette.resolved(colorScheme: colorScheme, reduceTransparency: reduceTransparency)
        content
            .scrollContentBackground(.hidden)
            .background(palette.bg.ignoresSafeArea())
            .tint(palette.accent)
            .glassTheme()
    }
}

extension View {
    func glassFormRows() -> some View {
        listRowBackground(Color.glassAdaptive(\.glassStrong))
    }

    func glassFormChrome() -> some View {
        modifier(GlassFormChromeModifier())
    }
}

// MARK: - iPad panes

/// iPadAutomationsG and iPadSettingsG: each column sits in its own bordered glass panel.
private struct GlassPaneModifier: ViewModifier {
    @Environment(\.glassPalette) private var palette

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: GlassMetrics.paneRadius, style: .continuous)
        content
            .clipShape(shape)
            // Pane screens paint `bg` themselves, so the list pane does too: both columns
            // read the same, separated by the panes' edges.
            .background(shape.fill(palette.bg))
            .overlay(shape.strokeBorder(palette.line, lineWidth: 1))
    }
}

/// The 22 pt bold heading that leads an iPad pane ("Automations", "healthmd CLI").
struct GlassPaneHeading: View {
    let title: String

    @Environment(\.glassPalette) private var palette

    var body: some View {
        Text(title)
            .font(.system(size: 22, weight: .bold))
            .foregroundStyle(palette.text)
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// One plain row of an iPad list pane: no card, a rounded highlight when selected.
struct GlassPaneRowBackground: ViewModifier {
    let isSelected: Bool
    var cornerRadius: CGFloat = 14

    @Environment(\.glassPalette) private var palette

    func body(content: Content) -> some View {
        content
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    // `line` reads on light glass too, as in the sidebar.
                    .fill(isSelected ? palette.line : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

extension View {
    func glassPane() -> some View { modifier(GlassPaneModifier()) }
}

/// Lays pieces out left to right and starts a new line when the next one does not fit, so
/// chip rows wrap instead of running off the panel's edge.
struct GlassFlowLayout: Layout {
    var spacing: CGFloat = 8
    /// Space between lines; defaults to `spacing`.
    var lineSpacing: CGFloat?

    private var rowGap: CGFloat { lineSpacing ?? spacing }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxX: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width { x = 0; y += rowHeight + rowGap; rowHeight = 0 }
            x += size.width + spacing
            maxX = max(maxX, x - spacing)
            rowHeight = max(rowHeight, size.height)
        }
        return CGSize(width: min(maxX, width), height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX { x = bounds.minX; y += rowHeight + rowGap; rowHeight = 0 }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
